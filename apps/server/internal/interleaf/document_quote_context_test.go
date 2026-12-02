package interleaf

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

func TestDocumentChatSendsOriginalPDFOnceAtSessionStart(t *testing.T) {
	const (
		quotedPage = "The coefficient QUOTED_PAGE_RHO is the normalized residual."
		lastPage   = "The final appendix defines WHOLE_PAPER_SENTINEL."
	)
	s, image := imageFixture(t)
	d, err := s.Store.Document("doc")
	if err != nil {
		t.Fatal(err)
	}
	original := []byte("%PDF-1.7\noriginal PDF fixture\n%%EOF")
	encodedPDF := "data:application/pdf;base64," + base64.StdEncoding.EncodeToString(original)
	if err = os.WriteFile(s.Store.File(d), original, 0600); err != nil {
		t.Fatal(err)
	}
	layout, err := s.readLayout("doc")
	if err != nil {
		t.Fatal(err)
	}
	layout.Blocks[0].Label = "display_formula"
	layout.Blocks[0].Bounds.X, layout.Blocks[0].Bounds.Y = .2, .45
	layout.Blocks[0].Bounds.Width, layout.Blocks[0].Bounds.Height = .34, .08
	section := PDFBlock{ID: "p1-b3", Page: 1, Label: "paragraph_title", Text: "3.2. Calibration"}
	section.Bounds.X, section.Bounds.Y = .15, .18
	section.Bounds.Width, section.Bounds.Height = .6, .04
	before := PDFBlock{ID: "p1-b4", Page: 1, Label: "text", Text: "We minimize the weighted response residual."}
	before.Bounds.X, before.Bounds.Y = .15, .28
	before.Bounds.Width, before.Bounds.Height = .7, .07
	number := PDFBlock{ID: "p1-b5", Page: 1, Label: "formula_number", Text: "(1)"}
	number.Bounds.X, number.Bounds.Y = .67, .47
	number.Bounds.Width, number.Bounds.Height = .04, .03
	layout.Blocks = append(append([]PDFBlock{section, before}, layout.Blocks...), number)
	pages := []string{
		quotedPage,
		"The reader's current viewport describes the experimental setup.",
		"The next page compares the baseline and proposed methods.",
		"An intermediate appendix lists runtime measurements.",
		lastPage,
	}
	layout.Pages = len(pages)
	for index, content := range pages {
		page := index + 1
		block := PDFBlock{Page: page, ID: fmt.Sprintf("p%d-b2", page), Label: "text", Text: content}
		block.Bounds.X, block.Bounds.Y = .15, .6
		block.Bounds.Width, block.Bounds.Height = .7, .1
		layout.Blocks = append(layout.Blocks, block)
	}
	if err = os.WriteFile(filepath.Join(s.analysisDir("doc"), "manifest.json"), []byte(jsonText(layout)), 0600); err != nil {
		t.Fatal(err)
	}
	corpus, err := s.documentCorpus(t.Context(), "doc", nil)
	if err != nil {
		t.Fatal(err)
	}
	if corpus.Coverage.Status != "ready" || corpus.Coverage.SearchableUnits != len(pages) {
		t.Fatalf("quote test requires complete PDF text: %+v", corpus.Coverage)
	}

	type payload struct {
		Model    string          `json:"model"`
		Messages json.RawMessage `json:"messages"`
	}
	requests := make(chan payload, 12)
	var failNextReply atomic.Bool
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			fmt.Fprint(w, `{"data":[{"id":"text-model","context_window":32768},{"id":"vision-model","context_window":32768}]}`)
			return
		}
		var body payload
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
			http.Error(w, "invalid fixture request", http.StatusBadRequest)
			return
		}
		requests <- body
		if failNextReply.Swap(false) {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, `data: {"choices":[{"index":0,"delta":{"content":"Incomplete fixture reply."}}]}`+"\n\n")
			return
		}
		writeConversationReply(w, "Fixture answer.", "")
	}))
	defer endpoint.Close()
	_, err = s.saveNativeAIConfig(nativeUpdate(t, fmt.Sprintf(
		`{"version":2,"connection":{"protocol":"openai","url":%q,"key":null},"models":{"chat":"text-model","vision":"vision-model"}}`, endpoint.URL,
	)))
	if err != nil {
		t.Fatal(err)
	}
	config, err := s.readNativeAIConfig()
	if err != nil {
		t.Fatal(err)
	}
	for _, model := range []string{"text-model", "vision-model"} {
		config.Capabilities[apiCapabilityKey(model)] = Capability{
			Text: true, Vision: model == "vision-model", Fingerprint: nativeConfigPrint(config.Connection, model),
		}
	}
	if err = s.writeNativeAIConfig(config); err != nil {
		t.Fatal(err)
	}

	wire := func(t *testing.T, run ChatRun, model, status string) string {
		t.Helper()
		record := awaitRunTest(t, s, run)
		if record.Status != status {
			t.Fatal(record.Status, record.Error, jsonText(record.Events))
		}
		select {
		case body := <-requests:
			if body.Model != model {
				t.Errorf("provider received model %q, want %q", body.Model, model)
			}
			return string(body.Messages)
		default:
			t.Fatal("provider did not receive the chat turn")
			return ""
		}
	}
	quote := func(t *testing.T, session ChatSession, messageID string) ChatRun {
		t.Helper()
		out := request(t, s, "POST", "/api/documents/doc/chat-sessions/"+session.ID+"/chat", strings.NewReader(jsonText(map[string]any{
			"provider":        "api",
			"prompt":          "Explain this equation.",
			"context":         "",
			"attachments":     []string{"p1-b1"},
			"readingLocation": map[string]any{"type": "pdf", "page": 2},
			"userMessageId":   messageID,
		})))
		if out.Code != http.StatusAccepted {
			t.Fatal(out.Code, out.Body.String())
		}
		var run ChatRun
		if err := json.Unmarshal(out.Body.Bytes(), &run); err != nil {
			t.Fatal(err)
		}
		return run
	}
	session := createSessionTest(t, s)
	ordinary := wire(t, startSessionTest(t, s, session, "Hello"), "text-model", "completed")
	if !strings.Contains(ordinary, encodedPDF) {
		t.Error("opening question did not receive the original PDF bytes")
	}
	if strings.Contains(ordinary, lastPage) {
		t.Error("opening question sent an extracted whole-paper text pack")
	}

	first := wire(t, quote(t, session, id()), "vision-model", "completed")
	if !strings.Contains(first, base64.StdEncoding.EncodeToString(image)) {
		t.Error("first quote did not send the formula image")
	}
	if !strings.Contains(first, quotedPage) {
		t.Error("first quote lacked text from the attached formula's page")
	}
	for _, expected := range []string{
		"附件 1 · PDF 第 1 页 · 公式 (1)",
		"所属章节：3.2. Calibration",
		before.Text,
		"直接解释用户所问的内容",
	} {
		if !strings.Contains(first, expected) {
			t.Errorf("first quote lacked %q", expected)
		}
	}
	if strings.Contains(first, encodedPDF) || strings.Contains(first, lastPage) {
		t.Error("the first visual quote resent the original or a whole-paper text pack")
	}
	var saved string
	if err = s.Store.DB.QueryRow(`SELECT body FROM document_conversations WHERE document_id = ? AND provider = ?`, d.ID, conversationProvider(session.ID, "api")).Scan(&saved); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(saved, lastPage) || strings.Contains(saved, encodedPDF) {
		t.Error("the opening PDF or whole-paper text was saved into the session protocol")
	}
	var state documentConversation
	if err = json.Unmarshal([]byte(saved), &state); err != nil {
		t.Fatal(err)
	}
	for _, passage := range corpus.Passages {
		if passage.Text == quotedPage && !slices.Contains(state.ReadBlocks, passage.ID) {
			t.Error("quoted-page evidence was not persisted for later citation")
		}
		if passage.Text == lastPage && slices.Contains(state.ReadBlocks, passage.ID) {
			t.Error("first-turn-only evidence was persisted as already read")
		}
	}

	followup := wire(t, startSessionTest(t, s, session, "Why use that notation?"), "text-model", "completed")
	if !strings.Contains(followup, quotedPage) {
		t.Error("text follow-up lost the most recently quoted page after switching models")
	}
	if strings.Contains(followup, lastPage) {
		t.Error("text follow-up resent full paper text")
	}

	again := wire(t, quote(t, session, id()), "vision-model", "completed")
	if !strings.Contains(again, quotedPage) {
		t.Error("second quote lacked its page independently of the reader viewport")
	}
	if !strings.Contains(again, "附件 1 · PDF 第 1 页 · 公式 (1)") {
		t.Error("second quote did not carry its own explicit location")
	}
	if strings.Contains(again, lastPage) {
		t.Error("switching models allowed the same session to resend full paper text")
	}

	other := createSessionTest(t, s)
	otherMessageID := id()
	failNextReply.Store(true)
	failed := wire(t, quote(t, other, otherMessageID), "vision-model", "failed")
	if !strings.Contains(failed, encodedPDF) || strings.Contains(failed, lastPage) {
		t.Error("opening quote in a new session must send only the original and relevant excerpts")
	}
	retried := wire(t, quote(t, other, otherMessageID), "vision-model", "completed")
	if !strings.Contains(retried, encodedPDF) || strings.Contains(retried, lastPage) {
		t.Error("retrying a failed opening quote must send the original PDF again")
	}
	afterRetry := wire(t, quote(t, other, id()), "vision-model", "completed")
	if strings.Contains(afterRetry, encodedPDF) || strings.Contains(afterRetry, lastPage) {
		t.Error("a quote after a successful retry resent the original PDF")
	}
}

func TestDocumentQuoteContextKeepsQuotedPageWhenFullTextCannotFit(t *testing.T) {
	const nearby = "Rho is the normalized residual."
	for _, test := range []struct {
		name     string
		coverage string
		distant  string
	}{
		{name: "oversized", coverage: "ready", distant: strings.Repeat("A very long appendix. ", 2000)},
		{name: "incomplete", coverage: "partial", distant: "This appendix fits, but the text index is incomplete."},
	} {
		t.Run(test.name, func(t *testing.T) {
			agent := &documentAgent{
				contextTokens: 8192,
				conversation:  &documentConversation{SeenSources: map[string]bool{}},
				turnRead:      map[string]bool{},
				corpus: &documentCorpus{
					Revision: "current",
					Coverage: corpusCoverage{Status: test.coverage},
					Passages: []documentPassage{
						{ID: "nearby", Text: nearby, Location: json.RawMessage(`{"type":"pdf","page":1}`)},
						{ID: "distant", Text: test.distant, Location: json.RawMessage(`{"type":"pdf","page":5}`)},
					},
				},
			}
			messages := []toolCompletionMessage{{Role: "system", Content: "Answer from the evidence."}}
			question := toolCompletionMessage{Role: "user", Content: "Explain the equation."}
			saved, sent := agent.prepareQuoteContext(&chatInput{Attachments: []ImageAttachment{{Page: 1}}}, messages, question, nil)
			if !strings.Contains(sent.Content.(string), nearby) || saved.Content != sent.Content {
				t.Fatal("the quote must keep only the nearby excerpt when the full paper is unavailable")
			}
			if len(agent.Evidence) != 1 || agent.Evidence[0].BlockID != "nearby" {
				t.Fatalf("unexpected evidence: %+v", agent.Evidence)
			}
		})
	}
}

func TestDocumentQuoteContextKeepsNearbyProseOnRepeatedQuotesInLongChats(t *testing.T) {
	const nearby = "Rho is the normalized residual immediately after the equation."
	longBlock := PDFBlock{ID: "p1-b1", Page: 1, Text: strings.Repeat("远", 1200)}
	longBlock.Bounds.X = .15
	nearBlock := PDFBlock{ID: "p1-b3", Page: 1, Text: nearby}
	nearBlock.Bounds.X = .20
	agent := &documentAgent{
		contextTokens: 8192,
		conversation:  &documentConversation{SeenSources: map[string]bool{}},
		corpus: &documentCorpus{
			Revision: "current",
			Coverage: corpusCoverage{Status: "partial"},
			Passages: []documentPassage{
				{ID: longBlock.ID, Text: longBlock.Text, Location: json.RawMessage(jsonText(pdfBlockPassageLocation(longBlock)))},
				{ID: nearBlock.ID, Text: nearBlock.Text, Location: json.RawMessage(jsonText(pdfBlockPassageLocation(nearBlock)))},
			},
		},
	}
	messages := []toolCompletionMessage{
		{Role: "system", Content: "Answer from the evidence."},
		{Role: "user", Content: strings.Repeat("Old context. ", 3000)},
		{Role: "assistant", Content: "Previous answer."},
	}
	question := toolCompletionMessage{Role: "user", Content: "Explain the equation."}
	chat := &chatInput{Attachments: []ImageAttachment{{Page: 1, quoteNearby: []PDFBlock{longBlock, nearBlock}}}}
	for range 2 {
		agent.turnRead = map[string]bool{}
		saved, _ := agent.prepareQuoteContext(chat, messages, question, nil)
		if !strings.Contains(saved.Content.(string), nearby) || strings.Contains(saved.Content.(string), longBlock.Text) {
			t.Fatalf("the current quote must keep nearby prose within its budget: %s", saved.Content)
		}
		if messages[1].Role != "user" || !strings.HasPrefix(messages[1].Content.(string), "Old context.") {
			t.Fatal("quote preparation overwrote existing history")
		}
	}
}
