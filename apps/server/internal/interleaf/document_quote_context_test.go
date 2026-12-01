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

func TestDocumentQuoteContextSeedsOnceAcrossModels(t *testing.T) {
	const (
		quotedPage = "The coefficient QUOTED_PAGE_RHO is the normalized residual."
		lastPage   = "The final appendix defines WHOLE_PAPER_SENTINEL."
	)
	s, image := imageFixture(t)
	d, err := s.Store.Document("doc")
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(s.Store.File(d), []byte("original PDF fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	layout, err := s.readLayout("doc")
	if err != nil {
		t.Fatal(err)
	}
	layout.Blocks[0].Label = "display_formula"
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
	if strings.Contains(ordinary, lastPage) {
		t.Error("an ordinary question before the first quote sent the full paper")
	}

	first := wire(t, quote(t, session, id()), "vision-model", "completed")
	if !strings.Contains(first, base64.StdEncoding.EncodeToString(image)) {
		t.Error("first quote did not send the formula image")
	}
	if !strings.Contains(first, quotedPage) {
		t.Error("first quote lacked text from the attached formula's page")
	}
	if !strings.Contains(first, lastPage) {
		t.Error("first quote lacked text from the far end of the paper")
	}
	var saved string
	if err = s.Store.DB.QueryRow(`SELECT body FROM document_conversations WHERE document_id = ? AND provider = ?`, d.ID, conversationProvider(session.ID, "api")).Scan(&saved); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(saved, lastPage) {
		t.Error("the first quote's full text was saved into the session protocol")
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
	if strings.Contains(again, lastPage) {
		t.Error("switching models allowed the same session to resend full paper text")
	}

	other := createSessionTest(t, s)
	otherMessageID := id()
	failNextReply.Store(true)
	failed := wire(t, quote(t, other, otherMessageID), "vision-model", "failed")
	if !strings.Contains(failed, lastPage) {
		t.Error("the first quote in a new session did not send full paper text")
	}
	retried := wire(t, quote(t, other, otherMessageID), "vision-model", "completed")
	if !strings.Contains(retried, lastPage) {
		t.Error("retrying a failed first quote lost the full paper text")
	}
	afterRetry := wire(t, quote(t, other, id()), "vision-model", "completed")
	if strings.Contains(afterRetry, lastPage) {
		t.Error("a quote after a successful retry resent full paper text")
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
