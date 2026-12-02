package interleaf

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"io"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"
)

type ImageAttachment struct {
	ID      string `json:"id"`
	Page    int    `json:"page"`
	Label   string `json:"label"`
	Caption string `json:"caption,omitempty"`
	Kind    string `json:"kind,omitempty"`

	// Nearest parser prose for this request, matched against the citation index.
	quoteNearby []PDFBlock
}

type chatImage struct {
	attachment ImageAttachment
	data       []byte
	text       string
}

func (s *Server) readBlockImage(documentID, blockID string) (PDFBlock, []byte, error) {
	if !blockIDPattern.MatchString(blockID) {
		return PDFBlock{}, nil, errors.New("图片编号无效")
	}
	layout, err := s.readLayout(documentID)
	if err != nil {
		return PDFBlock{}, nil, errors.New("图片索引不可用")
	}
	return s.readIndexedBlockImage(documentID, blockID, layout.Blocks)
}

func (s *Server) readIndexedBlockImage(documentID, blockID string, blocks []PDFBlock) (PDFBlock, []byte, error) {
	for _, block := range blocks {
		if block.ID != blockID || block.Image == "" {
			continue
		}
		root, err := os.OpenRoot(s.analysisDir(documentID))
		if err != nil {
			return block, nil, err
		}
		defer root.Close()
		file, err := root.Open(block.Image)
		if err != nil {
			return block, nil, errors.New("图片附件不可读")
		}
		defer file.Close()
		data, err := io.ReadAll(io.LimitReader(file, maxChatImageBytes+1))
		if err != nil || len(data) > maxChatImageBytes {
			return block, nil, errors.New("图片附件过大或不可读")
		}
		config, err := png.DecodeConfig(bytes.NewReader(data))
		if err != nil || config.Width <= 0 || config.Height <= 0 || config.Width > maxChatImagePixels/config.Height {
			return block, nil, errors.New("图片附件格式无效")
		}
		return block, data, nil
	}
	return PDFBlock{}, nil, errors.New("这份文档中没有此图片")
}

// The capability-authenticated preview passes a nil session. Chat input and
// history replays must always supply their session, even for a legacy request.
func (s *Server) readChatImage(ctx context.Context, documentID, imageID string, sessionID *string, layout *layoutManifest) (chatImage, error) {
	if chatImageUploadID.MatchString(imageID) {
		image := chatImage{attachment: ImageAttachment{ID: imageID, Kind: "upload"}}
		if err := s.Store.DB.QueryRowContext(ctx, `SELECT i.label,i.data FROM chat_images i JOIN chat_sessions c ON c.id=i.session_id
			WHERE i.id=? AND c.document_id=? AND i.session_id=COALESCE(?,i.session_id)`, imageID, documentID, sessionID).Scan(&image.attachment.Label, &image.data); err != nil {
			return chatImage{}, errors.New("这份文档中没有此图片附件")
		}
		return image, nil
	}
	var block PDFBlock
	var data []byte
	var err error
	if layout != nil && blockIDPattern.MatchString(imageID) {
		block, data, err = s.readIndexedBlockImage(documentID, imageID, layout.Blocks)
	} else {
		block, data, err = s.readBlockImage(documentID, imageID)
	}
	if err != nil {
		return chatImage{}, err
	}
	return chatImage{attachment: ImageAttachment{ID: block.ID, Page: block.Page, Label: block.Label, Caption: block.Caption}, data: data, text: block.Text}, nil
}

func (s *Server) serveChatImage(w http.ResponseWriter, r *http.Request, documentID, imageID string) {
	image, err := s.readChatImage(r.Context(), documentID, imageID, nil, nil)
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "private, no-cache")
	http.ServeContent(w, r, imageID+".png", time.Time{}, bytes.NewReader(image.data))
}
func (s *Server) chatDocument(w http.ResponseWriter, r *http.Request, document Document, provider, question, textContext string, references json.RawMessage, ids []string, readingLocation json.RawMessage, userMessageID string) {
	documentID := document.ID
	prep, finishPrep, prepErr := s.beginDocumentTask(r.Context(), document.ID)
	if prepErr != nil {
		fail(w, 404, "文档已不可用")
		return
	}
	defer finishPrep()
	r = r.WithContext(prep)

	if len(ids) > 4 {
		fail(w, 400, "每次最多附加 4 张图片")
		return
	}
	images := [][]byte{}
	attachments := []ImageAttachment{}
	var attachmentGeneration uint64
	var layout *layoutManifest
	if slices.ContainsFunc(ids, blockIDPattern.MatchString) {
		attachmentGeneration = s.parserGeneration(documentID)
		current, err := s.readLayout(documentID)
		if err != nil {
			fail(w, http.StatusBadRequest, "图片索引不可用")
			return
		}
		layout = &current
	}
	seen := map[string]bool{}
	size := 0
	sessionID := r.PathValue("session")
	var descriptions strings.Builder
	for _, id := range ids {
		if seen[id] {
			continue
		}
		seen[id] = true
		image, err := s.readChatImage(r.Context(), documentID, id, &sessionID, layout)
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		size += len(image.data)
		if size > 32<<20 {
			fail(w, 400, "图片附件总大小超过限制")
			return
		}
		images = append(images, image.data)
		if image.attachment.Page > 0 && layout != nil {
			quote := locatePDFQuote(*layout, id)
			image.attachment.quoteNearby = quote.Nearby
			appendPDFQuoteDescription(&descriptions, len(images), image, quote)
		}
		attachments = append(attachments, image.attachment)
	}
	role := taskChat
	if len(images) > 0 {
		role = taskVision
	}
	service := s.currentGenerationServiceContext(r.Context(), role)
	if err := service.ValidateInput(AIInput{Images: images}, true); err != nil {
		fail(w, 400, err.Error())
		return
	}
	if r.PathValue("session") != "" {
		user := Message{ID: userMessageID, DocumentID: documentID, Role: "user", Content: question, Context: textContext, References: references, Attachments: attachments, ReadingLocation: readingLocation}
		s.startSessionChat(w, r, document, service, user, images, textContext+descriptions.String(), attachmentGeneration)
		return
	}
	if !s.aiMu.TryLock() {
		fail(w, 409, "已有 AI 请求正在运行，请稍后再试")
		return
	}
	defer s.aiMu.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Minute)
	defer cancel()
	ctx, finish, taskErr := s.beginDocumentTask(ctx, documentID)
	if taskErr != nil {
		fail(w, 404, "文档已不可用")
		return
	}
	defer finish()
	messages, err := s.Store.chatHistory(documentID)
	if err != nil {
		fail(w, 500, "无法读取聊天历史")
		return
	}
	user := Message{ID: userMessageID, DocumentID: documentID, Role: "user", Content: question, Context: textContext, References: references, Attachments: attachments, ReadingLocation: readingLocation}
	history, status, err := s.Store.prepareChatQuestion(messages, user)
	if err != nil {
		fail(w, status, err.Error())
		return
	}
	chat := &chatInput{server: s, DocumentID: documentID, Title: document.Title, Summary: document.Metadata.Abstract, Question: question, CurrentText: textContext + descriptions.String(), History: history, ReadingLocation: readingLocation, Attachments: user.Attachments, attachmentGeneration: attachmentGeneration}
	s.streamChat(ctx, cancel, w, documentID, service, AIInput{Prompt: question, Images: images, Chat: chat})
}

func appendPDFQuoteDescription(out *strings.Builder, index int, image chatImage, quote pdfQuoteLocation) {
	label := image.attachment.Label
	switch label {
	case "image", "chart":
		label = "图"
	case "table":
		label = "表"
	case "display_formula", "inline_formula":
		label = "公式"
	}
	if quote.Number != "" {
		if label == "公式" {
			label += " (" + quote.Number + ")"
		} else {
			label += " " + quote.Number
		}
	}
	fmt.Fprintf(out, "\n附件 %d · PDF 第 %d 页 · %s\n", index, image.attachment.Page, label)
	if quote.Section != "" {
		fmt.Fprintf(out, "所属章节：%s\n", quote.Section)
	}
	if image.attachment.Caption != "" {
		fmt.Fprintf(out, "图注或表题：%s\n", image.attachment.Caption)
	}
	if image.text != "" {
		fmt.Fprintf(out, "附件文字（自动提取）：%s\n", documentExcerpt(image.text, 1600))
	}
}

// Called under aiMu: only the unanswered tail may be reused. Never delete a
// saved answer or resend the failed question as both history and current input.
func (s *Store) prepareChatQuestion(messages []Message, user Message) ([]Message, int, error) {
	if user.ID != "" {
		for i, m := range messages {
			if m.ID != user.ID {
				continue
			}
			if i != len(messages)-1 || m.Role != "user" {
				return nil, 409, errors.New("这轮问题已有回答或后续对话，请同步记录")
			}
			if !sameChatQuestion(m, user) {
				return nil, 409, errors.New("重新生成必须保留原问题、引用、附件和阅读位置")
			}
			return messages[:i], 0, nil
		}
		// IDs are global; a request must never reuse another document's message.
		var exists int
		if err := s.DB.QueryRow("SELECT count(*) FROM messages WHERE id=?", user.ID).Scan(&exists); err != nil {
			return nil, 500, errors.New("无法核对问题消息")
		}
		if exists != 0 {
			return nil, 409, errors.New("问题消息编号已被使用")
		}
	}
	if err := s.saveMessage(user); err != nil {
		return nil, 500, errors.New("无法保存对话")
	}
	return messages, 0, nil
}

func sameChatQuestion(a, b Message) bool {
	if a.SessionID != b.SessionID || a.Content != b.Content || a.Context != b.Context || !sameChatJSON(a.References, b.References) || !sameChatJSON(a.ReadingLocation, b.ReadingLocation) || len(a.Attachments) != len(b.Attachments) {
		return false
	}
	for i := range a.Attachments {
		if a.Attachments[i].ID != b.Attachments[i].ID {
			return false
		}
	}
	return true
}

func sameChatJSON(a, b json.RawMessage) bool {
	// Omitted and empty optional context are equivalent, including old records.
	canonical := func(raw json.RawMessage) string {
		if len(raw) == 0 {
			return "null"
		}
		var value any
		if json.Unmarshal(raw, &value) != nil {
			return string(raw)
		}
		if list, ok := value.([]any); ok && len(list) == 0 {
			return "null"
		}
		data, _ := json.Marshal(value)
		return string(data)
	}
	return canonical(a) == canonical(b)
}
