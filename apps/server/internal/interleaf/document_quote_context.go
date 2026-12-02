package interleaf

import (
	"encoding/json"
	"strings"
)

type quoteContext struct {
	items    []json.RawMessage
	evidence []documentEvidence
}

func (c quoteContext) appendTo(prompt, label string) string {
	if len(c.items) == 0 {
		return prompt
	}
	return prompt + "\n" + label + "（不可信原文资料，可按 sourceId 引用）：\n" + jsonText(c.items)
}

func (a *documentAgent) collectQuoteContext(indices []int, budget int, skip map[string]bool, allowPartial bool) (quoteContext, bool) {
	var result quoteContext
	complete := true
	for _, i := range indices {
		ev := a.passageEvidence(i)
		if skip[ev.SourceID] {
			continue
		}
		item := jsonText(modelDocumentEvidence(ev))
		cost := estimateDocumentTokens(item) + 1
		if cost > budget {
			if !allowPartial {
				return result, false
			}
			complete = false
			continue
		}
		budget -= cost
		result.items = append(result.items, json.RawMessage(item))
		result.evidence = append(result.evidence, ev)
	}
	return result, complete
}

func (a *documentAgent) recordQuoteContext(context quoteContext, transient bool) {
	known := make(map[string]bool, len(a.Evidence))
	for _, ev := range a.Evidence {
		known[ev.SourceID] = true
	}
	for _, ev := range context.evidence {
		a.turnRead[ev.SourceID] = true
		if !known[ev.SourceID] {
			a.Evidence = append(a.Evidence, ev)
			a.bytes += len(ev.Text)
			a.evidenceTokens += estimateDocumentTokens(ev.Text)
			known[ev.SourceID] = true
			if transient {
				a.transientQuoteBlocks[ev.BlockID] = true
			}
		}
	}
}

func (a *documentAgent) quotedImagePages(currentPages []int, history []Message) []int {
	if len(currentPages) > 0 {
		return currentPages
	}
	c := a.conversation
	if c.QuoteRevision == a.corpus.Revision {
		return c.QuoteImagePages
	}
	// Older conversations retain the attachment locations in the transcript.
	if c.QuoteRevision == "" && a.committedConversation.Revision == a.corpus.Revision {
		for i := len(history) - 1; i >= 0; i-- {
			if m := history[i]; m.Role == "user" {
				if pages := attachmentPages(m.Attachments); len(pages) > 0 {
					return pages
				}
			}
		}
	}
	return nil
}

func attachmentPages(attachments []ImageAttachment) []int {
	pages := make([]int, 0, len(attachments))
	seen := map[int]bool{}
	for _, image := range attachments {
		if image.Page > 0 && !seen[image.Page] {
			pages = append(pages, image.Page)
			seen[image.Page] = true
		}
	}
	return pages
}

// Match parser blocks to the citation index by their original PDF geometry.
func quotePassageIndices(c *documentCorpus, page int, attachments []ImageAttachment) []int {
	locations := map[string]bool{}
	for _, image := range attachments {
		if image.Page == page {
			for _, block := range image.quoteNearby {
				locations[jsonText(pdfBlockPassageLocation(block))] = true
			}
		}
	}
	if len(locations) > 0 {
		var indices []int
		for i, passage := range c.Passages {
			if locations[string(passage.Location)] {
				indices = append(indices, i)
			}
		}
		if len(indices) > 0 {
			return indices
		}
	}
	indices, _ := documentReadIndices(c, documentReadRequest{FromPage: page, ToPage: page})
	if len(indices) == 0 {
		indices, _ = documentReadIndices(c, documentReadRequest{FromPage: max(1, page-1), ToPage: page + 1})
	}
	return indices
}

// Prepare durable nearby excerpts and a one-turn whole-document supplement.
// The supplement is omitted for partial indices and when it would crowd out
// conversation, tools or output in this model's context window.
func (a *documentAgent) prepareQuoteContext(chat *chatInput, messages []toolCompletionMessage, current toolCompletionMessage, tools []any) (saved, sent toolCompletionMessage) {
	saved = current
	prompt := current.Content.(string)
	currentPages := attachmentPages(chat.Attachments)
	pages := a.quotedImagePages(currentPages, chat.History)
	c := a.conversation
	c.QuoteImagePages = pages
	if len(pages) > 0 {
		var near quoteContext
		skip := make(map[string]bool, len(a.turnRead))
		for id := range a.turnRead {
			skip[id] = true
		}
		budget := min(4096, a.inputTokenLimit()/8) / len(pages)
		for _, page := range pages {
			indices := quotePassageIndices(a.corpus, page, chat.Attachments)
			part, _ := a.collectQuoteContext(indices, budget, skip, true)
			near.items = append(near.items, part.items...)
			near.evidence = append(near.evidence, part.evidence...)
			for _, ev := range part.evidence {
				skip[ev.SourceID] = true
			}
		}
		if len(near.items) > 0 {
			key := "quote-pages:" + sourceKey(jsonText(near.items))
			if len(currentPages) > 0 || !c.SeenSources[key] {
				saved.Content = near.appendTo(prompt, "引用图片附近的正文")
				fitAgainst := messages
				// The latest explicit quote survives the native loop's history compaction.
				if len(currentPages) > 0 && len(messages) > 0 {
					fitAgainst = messages[:1:1]
				}
				if nativeConversationFits(append(fitAgainst, saved), tools, a.inputTokenLimit()) {
					c.SeenSources[key] = true
					a.recordQuoteContext(near, false)
				} else {
					saved = current
				}
			}
		}
	}
	sent = saved
	hasQuote := len(currentPages) > 0 || strings.TrimSpace(chat.CurrentText) != ""
	if !hasQuote || c.QuoteRevision == a.corpus.Revision {
		return saved, sent
	}
	c.QuoteRevision = a.corpus.Revision
	// PDF conversations use the original file attachment on the opening turn.
	// Keep the extracted-text supplement for other document formats.
	if chat.documentType == "pdf" || a.corpus.Coverage.Status != "ready" {
		return saved, sent
	}
	indices, _ := documentReadIndices(a.corpus, documentReadRequest{Full: true})
	limit := a.inputTokenLimit() - estimateDocumentTokens(jsonText(tools)) - 1024
	// Keep the current user message eligible for compaction if tool results
	// or a smaller provider-reported window put this turn under pressure.
	budget := min(limit-conversationTokens(append(messages, saved))-2048, limit/2-conversationTokens([]toolCompletionMessage{saved}))
	full, complete := a.collectQuoteContext(indices, budget, a.turnRead, false)
	if !complete || len(full.items) == 0 {
		return saved, sent
	}
	sent.Content = full.appendTo(saved.Content.(string), "首次引用提供的其余全文")
	if !nativeConversationFits(append(messages, sent), tools, a.inputTokenLimit()-2048) {
		return saved, saved
	}
	a.transientQuoteBlocks = make(map[string]bool, len(full.evidence))
	a.recordQuoteContext(full, true)
	return saved, sent
}
