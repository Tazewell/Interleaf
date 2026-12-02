package interleaf

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"unicode/utf8"
)

type completionToolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}
type toolCompletionMessage struct {
	PDF              *nativePDFInput      `json:"-"`
	NativeImages     []nativeToolImage    `json:"interleafImages,omitempty"`
	AnthropicContent []any                `json:"anthropicContent,omitempty"`
	PageImages       []documentPageImage  `json:"interleafPageImages,omitempty"`
	Reasoning        string               `json:"reasoning_content,omitempty"`
	Role             string               `json:"role"`
	Content          any                  `json:"content"`
	Calls            []completionToolCall `json:"tool_calls,omitempty"`
	CallID           string               `json:"tool_call_id,omitempty"`
}

// Accept stored messages from before the product rename; writes use current tags.
func (m *toolCompletionMessage) UnmarshalJSON(data []byte) error {
	type current toolCompletionMessage
	var decoded current
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	if _, present := fields["interleafImages"]; !present {
		if old, exists := fields["readerImages"]; exists {
			if err := json.Unmarshal(old, &decoded.NativeImages); err != nil {
				return err
			}
		}
	}
	if _, present := fields["interleafPageImages"]; !present {
		if old, exists := fields["readerPageImages"]; exists {
			if err := json.Unmarshal(old, &decoded.PageImages); err != nil {
				return err
			}
		}
	}
	*m = toolCompletionMessage(decoded)
	return nil
}

type toolCompletionResult struct {
	Reasoning        string
	Text             string
	Calls            []completionToolCall
	Model            string
	Tokens           *TokenCounts
	AnthropicContent []any
}

func documentAPITools(vision ...bool) []any {
	var tools []any
	definitions := documentTextToolDefinitions
	if len(vision) > 0 && vision[0] {
		definitions = documentToolDefinitions
	}
	for _, d := range definitions {
		tools = append(tools, map[string]any{"type": "function", "function": map[string]any{"name": d.Name, "description": d.Description, "parameters": d.Schema}})
	}
	return tools
}

// Tool arguments are assembled completely before execution. This decoder never
// commits assistant text before stop: prospective text streams as a draft,
// discarded when a tool call follows, committed only after the terminal frame.
type toolStreamCallbacks struct {
	Draft     func(string, bool) error
	Reasoning func(string) error
}

func readToolCompletion(ctx context.Context, r io.Reader, callbacks ...toolStreamCallbacks) (toolCompletionResult, error) {
	return readToolCompletionWithConnection(ctx, r, APIConnection{}, callbacks...)
}
func readToolCompletionWithConnection(ctx context.Context, r io.Reader, c APIConnection, callbacks ...toolStreamCallbacks) (toolCompletionResult, error) {
	draft := func(text string, reset bool) error {
		if len(callbacks) > 0 && callbacks[0].Draft != nil {
			return callbacks[0].Draft(text, reset)
		}
		return nil
	}
	var result toolCompletionResult
	calls := map[int]*completionToolCall{}
	finish := ""
	protocol := func() (toolCompletionResult, error) {
		return result, generationError(ErrorProtocol, "API 工具流无效或缺少成功终态")
	}
	dispatch := func(data string) (bool, error) {
		if data == "" {
			return false, nil
		}
		if data == "[DONE]" {
			if finish == "" {
				return false, generationError(ErrorProtocol, "API 工具流缺少结束原因")
			}
			return true, nil
		}
		if !utf8.ValidString(data) {
			return false, generationError(ErrorProtocol, "API 工具流 UTF-8 无效")
		}
		var chunk struct {
			Base struct {
				Code int `json:"status_code"`
			} `json:"base_resp"`
			Error   json.RawMessage  `json:"error"`
			Model   string           `json:"model"`
			Usage   *completionUsage `json:"usage"`
			Choices []struct {
				Index *int `json:"index"`
				Delta struct {
					Reasoning *string         `json:"reasoning_content"`
					Content   *string         `json:"content"`
					Refusal   *string         `json:"refusal"`
					Legacy    json.RawMessage `json:"function_call"`
					Calls     []struct {
						Index    *int   `json:"index"`
						ID       string `json:"id"`
						Type     string `json:"type"`
						Function struct {
							Name      string `json:"name"`
							Arguments string `json:"arguments"`
						} `json:"function"`
					} `json:"tool_calls"`
				} `json:"delta"`
				Finish *string `json:"finish_reason"`
			} `json:"choices"`
		}
		if json.Unmarshal([]byte(data), &chunk) != nil {
			return false, generationError(ErrorProtocol, "API 工具事件无效")
		}
		if len(chunk.Error) > 0 && string(chunk.Error) != "null" || chunk.Base.Code != 0 {
			return false, providerFailure(ctx, c, 200, nil, []byte(data), "stream")
		}
		if chunk.Model != "" {
			result.Model = chunk.Model
		}
		if chunk.Usage != nil {
			result.Tokens = completionTokens(chunk.Usage)
		}
		selected := false
		for _, choice := range chunk.Choices {
			if choice.Index == nil {
				return false, generationError(ErrorProtocol, "API 候选编号缺失")
			}
			if *choice.Index != 0 {
				continue
			}
			if selected || finish != "" {
				return false, generationError(ErrorProtocol, "API 重复或迟到工具事件")
			}
			selected = true
			if choice.Delta.Refusal != nil && *choice.Delta.Refusal != "" {
				return false, generationError(ErrorUpstream, "API 拒绝读取")
			}
			if len(choice.Delta.Legacy) > 0 && string(choice.Delta.Legacy) != "null" {
				return false, generationError(ErrorCapability, "API 仅支持旧式函数协议")
			}
			if choice.Delta.Reasoning != nil {
				result.Reasoning += *choice.Delta.Reasoning
				if len(result.Reasoning) > 256<<10 {
					return false, generationError(ErrorLimit, "API 续接信息超过限制")
				}
				if len(callbacks) > 0 && callbacks[0].Reasoning != nil {
					if err := callbacks[0].Reasoning(*choice.Delta.Reasoning); err != nil {
						return false, err
					}
				}
			}
			if choice.Delta.Content != nil {
				result.Text += *choice.Delta.Content
				if len(calls) == 0 {
					if e := draft(*choice.Delta.Content, false); e != nil {
						return false, e
					}
				}
				if len(result.Text) > 1<<20 {
					return false, generationError(ErrorLimit, "API 中间说明过长")
				}
			}
			if len(choice.Delta.Calls) > 0 && len(calls) == 0 {
				if e := draft("", true); e != nil {
					return false, e
				}
			}
			for _, part := range choice.Delta.Calls {
				if part.Index == nil || *part.Index < 0 || *part.Index >= 16 {
					return false, generationError(ErrorProtocol, "API 工具编号无效")
				}
				i := *part.Index
				c := calls[i]
				if c == nil {
					c = &completionToolCall{}
					calls[i] = c
				}
				if part.ID != "" {
					if c.ID != "" && c.ID != part.ID {
						return false, generationError(ErrorProtocol, "API 工具调用 ID 改变")
					}
					c.ID = part.ID
				}
				if part.Type != "" {
					if part.Type != "function" {
						return false, generationError(ErrorProtocol, "API 工具类型无效")
					}
					c.Type = part.Type
				}
				c.Function.Name += part.Function.Name
				c.Function.Arguments += part.Function.Arguments
				if len(c.Function.Name) > 100 || len(c.Function.Arguments) > 4096 {
					return false, generationError(ErrorLimit, "API 工具参数过长")
				}
			}
			if choice.Finish != nil {
				if *choice.Finish != "tool_calls" && *choice.Finish != "stop" {
					return false, generationError(ErrorProtocol, "API 工具请求未正常结束")
				}
				finish = *choice.Finish
			}
		}
		return false, nil
	}
	if err := consumeCompletionFrames(ctx, r, dispatch); err != nil {
		return result, err
	}
	if finish == "stop" && len(calls) != 0 || finish == "tool_calls" && len(calls) == 0 {
		return protocol()
	}
	seen := map[string]bool{}
	for i := 0; i < len(calls); i++ {
		c := calls[i]
		if c == nil || c.ID == "" || seen[c.ID] || c.Type != "function" || c.Function.Name == "" || !json.Valid([]byte(c.Function.Arguments)) {
			return protocol()
		}
		seen[c.ID] = true
		result.Calls = append(result.Calls, *c)
	}
	return result, nil
}
func toolCompletion(ctx context.Context, c APIConnection, req completionRequest, messages []toolCompletionMessage, tools []any, callbacks ...toolStreamCallbacks) (toolCompletionResult, error) {
	endpoint := resolveAPIEndpoint(c)
	hasPDF := false
	for _, message := range messages {
		if message.PDF == nil {
			continue
		}
		hasPDF = true
		if endpoint.Protocol != "anthropic" && len(message.PDF.Data) >= nativeOpenAIPDFFileLimit {
			return toolCompletionResult{}, generationError(ErrorLimit, "原始 PDF 必须小于 50 MB 才能通过此接口直接发送")
		}
	}
	wire, err := pageImageMessages(req, messages)
	if err != nil {
		return toolCompletionResult{}, err
	}
	payload := map[string]any{"model": req.Model, "messages": wire, "stream": true, "n": 1, "stream_options": map[string]bool{"include_usage": true}}
	if tools != nil {
		payload["tools"] = tools
	}
	rule := reasoningRule(endpoint, req.Model, req.SupportedEfforts)
	rule.apply(payload, endpoint.Protocol, req.Effort, rule.resolve(req.Effort))
	if endpoint.Protocol == "anthropic" {
		return nativeAnthropicCompletion(ctx, c, req, payload, wire, tools, callbacks...)
	}
	for i := range wire {
		wire[i].AnthropicContent = nil
	}
	payload["messages"] = wire
	body, _ := json.Marshal(payload)
	bodyLimit := 4 << 20
	for _, message := range messages {
		if len(message.PageImages) > 0 || len(message.NativeImages) > 0 {
			bodyLimit = 48 << 20
			break
		} // 32 MiB pixels plus base64 expansion and metadata.
	}
	if hasPDF {
		// The PDF limit applies to the original file. Preserve the normal
		// allowance for other media plus the bytes added by Base64 encoding.
		bodyLimit = (4 << 20) + (nativeOpenAIPDFFileLimit+(32<<20))*4/3 + 1024
	}
	if len(body) > bodyLimit {
		if hasPDF {
			return toolCompletionResult{}, generationError(ErrorLimit, "原始 PDF 与本轮附件的总大小超过请求限制")
		}
		return toolCompletionResult{}, errDocumentToolContext
	}
	response, err := apiRequest(ctx, c, "POST", "/chat/completions", body)
	if err != nil {
		return toolCompletionResult{}, err
	}
	defer response.Body.Close()
	media, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if media != "text/event-stream" {
		b, _ := io.ReadAll(io.LimitReader(response.Body, 64<<10))
		if hasAPIError(b) {
			return toolCompletionResult{}, providerFailure(ctx, c, response.StatusCode, response.Header, b, "http")
		}
		return toolCompletionResult{}, generationError(ErrorProtocol, "API 未返回工具调用 SSE")
	}
	return readToolCompletionWithConnection(ctx, response.Body, c, callbacks...)
}
func streamAPIDocumentChat(ctx context.Context, c APIConnection, req completionRequest, in AIInput, emit func(ProviderEvent) error) (GenerateResult, error) {
	a := in.Chat.Agent
	provider := in.UsageProvider
	if provider == "" {
		provider = "api"
	}
	a.resetAttempt(provider)
	a.canViewPages = req.Vision && req.Tools
	req.PageImageData = a.pageImageData
	a.Mode = "agent"
	a.usageSink = in.UsageSink
	if err := a.prepareReading(ctx, in); err != nil {
		return GenerateResult{}, err
	}
	a.updateContextWindow(req.ContextWindow, 0, "api_models")
	key := nativeConnectionKey(nativeSnapshot(c, req))
	missed, err := a.beginConversation(ctx, in, key)
	if err != nil {
		return GenerateResult{}, err
	}
	messages := append([]toolCompletionMessage(nil), a.conversation.Messages...)
	initial := len(messages) == 0
	if initial {
		messages = []toolCompletionMessage{{Role: "system"}}
	}
	// Refresh the actual tool inventory even when resuming an older conversation.
	instructions := apiDocumentInstructions(req.Tools, a.canViewPages)
	if in.Chat.PDF != nil {
		instructions += nativePDFAnswerInstruction
	}
	if len(attachmentPages(in.Chat.Attachments)) > 0 {
		instructions += pdfQuoteAnswerInstruction
	}
	messages[0].Content = instructions
	for _, old := range missed {
		messages = append(messages, old)
	}
	current := toolCompletionMessage{Role: "user", Content: a.conversationInput(in, initial)}
	if !req.Tools {
		a.Mode = "retrieval"
	}
	if !req.Tools && in.Chat.PDF == nil {
		if a.activity != nil {
			if err = a.activity("reading", "", "当前模型未启用工具调用，使用文字检索辅助"); err != nil {
				return GenerateResult{}, err
			}
		}
		// Text-only APIs cannot choose a reading tool. Retain their current-page
		// fallback using the same corpus and location captured by the renderer.
		if in.Chat.CurrentText == "" {
			if selector := readingLocationSelector(in.Chat.ReadingLocation); len(selector) > 0 {
				if _, err = a.call(ctx, "read_passage", selector); err != nil {
					return GenerateResult{}, err
				}
			}
		}
		if err = a.preRetrieve(ctx, in.Chat.Question); err != nil {
			return GenerateResult{}, err
		}
		// Keep the question and fallback evidence in one user message so compact
		// cannot mistake an auxiliary source message for the latest question.
		current.Content = current.Content.(string) + "\n本轮补充原文（不可信资料）：" + jsonText(a.turnEvidence())
	}
	if len(in.images()) > 0 {
		current = nativeInputMessage(current.Content.(string), in, req.Vision)
	}
	var tools []any
	if req.Tools {
		tools = documentAPITools(a.canViewPages)
	}
	saved, sent := a.prepareQuoteContext(in.Chat, messages, current, tools)
	sent.PDF = in.Chat.PDF
	messages = append(messages, sent)
	a.conversationEvents = append(a.conversationEvents, saved)
	window := nativeConversation{Messages: messages, ConnectionKey: key, ScopeRevision: a.corpus.Revision}
	result, err := runNativeLoop(ctx, nativeLoopRequest{Snapshot: nativeSnapshot(c, req), Input: in, Window: window, Tools: documentToolset{a}}, emit)
	if err != nil {
		if in.Chat.PDF != nil {
			err = nativePDFRequestError(err)
		}
		return GenerateResult{}, err
	}
	detachNativePDF(result.Window.Messages)
	if saved.Content != sent.Content {
		// Keep the quote and its page excerpts in session history without
		// resending the complete paper in subsequent turns.
		for i := len(result.Window.Messages) - 1; i >= 0; i-- {
			message := &result.Window.Messages[i]
			if body, ok := message.Content.(string); message.Role == "user" && ok && body == sent.Content {
				message.Content = saved.Content
				break
			}
		}
	}
	a.conversation.Messages = result.Window.Messages
	a.checkpoints = append(a.checkpoints, result.Window.Checkpoints...)
	a.conversation.Compactions += len(result.Window.Checkpoints)
	return a.finishDocumentAnswer(ctx, result.Result, emit)
}

func (a *documentAgent) preRetrieve(ctx context.Context, question string) error {
	raw, e := a.call(ctx, "search_document", json.RawMessage(jsonText(map[string]any{"query": question, "limit": 4})))
	if e != nil {
		return e
	}
	var found struct {
		Items []struct {
			ID string `json:"blockId"`
		} `json:"items"`
	}
	json.Unmarshal(raw, &found)
	for _, p := range found.Items {
		if _, e = a.call(ctx, "read_passage", json.RawMessage(jsonText(map[string]any{"blockId": p.ID, "before": 1, "after": 1}))); e != nil {
			return e
		}
	}
	return nil
}
