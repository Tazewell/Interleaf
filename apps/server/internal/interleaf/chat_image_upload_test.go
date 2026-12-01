package interleaf

import (
	"bytes"
	"encoding/json"
	"image"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
)

const chatImageUploadTestRoute = "/api/documents/doc/chat-images"

func TestChatImageUploadPersistsAsDocumentResource(t *testing.T) {
	s := testServer(t)
	if _, err := s.Store.DB.Exec(`INSERT INTO documents(id,type,title,author,size,created_at,last_opened_at) VALUES ('doc','epub','Book','',1,?,?),('other','epub','Other Book','',1,?,?)`, now(), now(), now(), now()); err != nil {
		t.Fatal(err)
	}
	var input bytes.Buffer
	if err := jpeg.Encode(&input, image.NewRGBA(image.Rect(0, 0, 5, 3)), nil); err != nil {
		t.Fatal(err)
	}
	session := createSessionTest(t, s)
	if response := request(t, s, http.MethodPost, chatImageUploadTestRoute, bytes.NewReader(input.Bytes())); response.Code != http.StatusBadRequest {
		t.Fatalf("upload without a session: %d %s", response.Code, response.Body)
	}
	if response := request(t, s, http.MethodPost, "/api/documents/other/chat-images?session="+session.ID, bytes.NewReader(input.Bytes())); response.Code != http.StatusNotFound {
		t.Fatalf("upload with another document's session: %d %s", response.Code, response.Body)
	}
	response := request(t, s, http.MethodPost, chatImageUploadTestRoute+"?session="+session.ID+"&name=folder%5Cscreenshot.jpg", bytes.NewReader(input.Bytes()))
	if response.Code != http.StatusCreated {
		t.Fatalf("upload JPEG: %d %s", response.Code, response.Body)
	}
	var attachment ImageAttachment
	if err := json.Unmarshal(response.Body.Bytes(), &attachment); err != nil {
		t.Fatal(err)
	}
	if !regexp.MustCompile(`^upload-[a-f0-9]{32}$`).MatchString(attachment.ID) || attachment.Page != 0 || attachment.Label != "screenshot.jpg" || attachment.Kind != "upload" {
		t.Fatalf("unexpected attachment: %+v", attachment)
	}
	store, err := OpenStore(s.Store.Root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.DB.Close() })
	reopened := NewServer(store, "test-secret", "")
	t.Cleanup(reopened.Close)
	preview := request(t, reopened, http.MethodGet, "/pub/test-secret/doc/assets/"+attachment.ID+".png", nil)
	if preview.Code != http.StatusOK || preview.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("preview after reopening: %d %s", preview.Code, preview.Body)
	}
	decoded, err := png.Decode(preview.Body)
	if err != nil || decoded.Bounds() != image.Rect(0, 0, 5, 3) {
		t.Fatalf("preview did not normalize JPEG: %v %v", decoded, err)
	}
	for path, want := range map[string]int{
		"/pub/wrong/doc/assets/" + attachment.ID + ".png":         http.StatusForbidden,
		"/pub/test-secret/other/assets/" + attachment.ID + ".png": http.StatusNotFound,
	} {
		if got := request(t, reopened, http.MethodGet, path, nil).Code; got != want {
			t.Errorf("foreign preview: %d, want %d", got, want)
		}
	}
	if deleted := request(t, reopened, http.MethodDelete, "/api/documents/doc/chat-sessions/"+session.ID, nil); deleted.Code != http.StatusOK {
		t.Fatalf("delete session: %d %s", deleted.Code, deleted.Body)
	}
	if preview := request(t, reopened, http.MethodGet, "/pub/test-secret/doc/assets/"+attachment.ID+".png", nil); preview.Code != http.StatusNotFound {
		t.Fatalf("deleted session left its upload available: %d", preview.Code)
	}
	remaining := createSessionTest(t, reopened)
	if response := request(t, reopened, http.MethodPost, chatImageUploadTestRoute+"?session="+remaining.ID, bytes.NewReader(input.Bytes())); response.Code != http.StatusCreated {
		t.Fatalf("upload to another session: %d %s", response.Code, response.Body)
	}
	if _, err = store.DB.Exec(`DELETE FROM documents WHERE id='doc'`); err != nil {
		t.Fatal(err)
	}
	var count int
	if err = store.DB.QueryRow(`SELECT count(*) FROM chat_images`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("document removal left uploaded bytes: count=%d err=%v", count, err)
	}
}

func TestChatImageUploadRejectsInvalidBytes(t *testing.T) {
	s, pixels := imageFixture(t)
	route := chatImageUploadTestRoute + "?session=" + createSessionTest(t, s).ID
	for name, invalid := range map[string][]byte{
		"arbitrary text": []byte("not an image"),
		"truncated PNG":  pixels[:len(pixels)/2],
	} {
		t.Run(name, func(t *testing.T) {
			response := request(t, s, http.MethodPost, route, bytes.NewReader(invalid))
			if response.Code != http.StatusBadRequest {
				t.Fatalf("invalid upload: %d %s", response.Code, response.Body)
			}
		})
	}
	unauthenticated := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:17840"+route, bytes.NewReader(pixels))
	response := httptest.NewRecorder()
	s.Handler().ServeHTTP(response, unauthenticated)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated upload: %d", response.Code)
	}
	response = request(t, s, http.MethodPost, route, bytes.NewReader(make([]byte, (16<<20)+1)))
	if response.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized upload: %d", response.Code)
	}
}

func TestChatImageUploadDoesNotConsumeFirstDocumentQuote(t *testing.T) {
	state := &documentConversation{}
	agent := &documentAgent{corpus: &documentCorpus{Revision: "current"}, conversation: state}
	chat := &chatInput{Attachments: []ImageAttachment{{ID: "upload-33333333333333333333333333333333", Kind: "upload"}}}
	current := toolCompletionMessage{Role: "user", Content: "About this screenshot"}
	agent.prepareQuoteContext(chat, nil, current, nil)
	if state.QuoteRevision != "" {
		t.Fatalf("upload consumed the first document quote: %s", state.QuoteRevision)
	}
}

func TestChatImageUploadSurvivesRetryAndContinuedChat(t *testing.T) {
	s, pixels := imageFixture(t)
	t.Cleanup(s.Close)
	session := createSessionTest(t, s)
	const trailing = "trailing private metadata"
	response := request(t, s, http.MethodPost, chatImageUploadTestRoute+"?session="+session.ID, bytes.NewReader(append(pixels, trailing...)))
	if response.Code != http.StatusCreated {
		t.Fatalf("upload PNG: %d %s", response.Code, response.Body)
	}
	var attachment ImageAttachment
	if err := json.Unmarshal(response.Body.Bytes(), &attachment); err != nil {
		t.Fatal(err)
	}
	if attachment.Label == "" {
		t.Fatal("unnamed screenshot has no label")
	}
	preview := request(t, s, http.MethodGet, "/pub/test-secret/doc/assets/"+attachment.ID+".png", nil)
	if preview.Code != http.StatusOK || strings.Contains(preview.Body.String(), trailing) {
		t.Fatalf("preview did not strip non-image bytes: %d", preview.Code)
	}
	// Uploaded screenshots do not depend on the current PDF parser generation.
	s.beginParserPublication("doc")()
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"data":[]}`))
			return
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || !strings.Contains(jsonText(body), imageData(preview.Body.Bytes())) {
			t.Errorf("provider did not receive the uploaded pixels: %v", err)
		}
		if calls.Add(1) == 1 {
			http.Error(w, "first request failed", http.StatusBadRequest)
			return
		}
		writeAPIReply(w, "Image explanation")
	}))
	t.Cleanup(upstream.Close)
	configureNativeTest(t, s, upstream.URL, "vision", true)
	sessionRoute := "/api/documents/doc/chat-sessions/" + session.ID
	question := map[string]any{"provider": "api", "prompt": "Explain my screenshot", "context": "", "attachments": []string{attachment.ID}, "userMessageId": "33333333333333333333333333333333"}
	otherSession := createSessionTest(t, s)
	blocked := request(t, s, http.MethodPost, "/api/documents/doc/chat-sessions/"+otherSession.ID+"/chat", strings.NewReader(jsonText(question)))
	if blocked.Code != http.StatusBadRequest || calls.Load() != 0 {
		t.Fatalf("another session could send the upload: %d %s", blocked.Code, blocked.Body)
	}
	runQuestion := func() chatRunRecord {
		t.Helper()
		response := request(t, s, http.MethodPost, sessionRoute+"/chat", strings.NewReader(jsonText(question)))
		if response.Code != http.StatusAccepted {
			t.Fatalf("start chat: %d %s", response.Code, response.Body)
		}
		var run ChatRun
		if err := json.Unmarshal(response.Body.Bytes(), &run); err != nil {
			t.Fatal(err)
		}
		return awaitRunTest(t, s, run)
	}
	if record := runQuestion(); record.Status != "failed" {
		t.Fatalf("expected retriable provider failure: %+v", record)
	}
	if record := runQuestion(); record.Status != "completed" {
		t.Fatalf("retry failed: %+v", record)
	}
	if record := awaitRunTest(t, s, startSessionTest(t, s, session, "What else?")); record.Status != "completed" || calls.Load() != 3 {
		t.Fatalf("continuation failed: %+v calls=%d", record, calls.Load())
	}
	history := request(t, s, http.MethodGet, sessionRoute+"/messages", nil)
	var messages []Message
	if err := json.Unmarshal(history.Body.Bytes(), &messages); err != nil || len(messages) != 4 || len(messages[0].Attachments) != 1 || messages[0].Attachments[0].ID != attachment.ID || strings.Contains(history.Body.String(), "data:image") {
		t.Fatalf("incorrect persisted transcript: %s (%v)", history.Body, err)
	}
}
