package interleaf

import (
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

type pdfQuoteLocation struct {
	Section string
	Number  string
	Nearby  []PDFBlock
}

const (
	pdfQuoteProsePerSide = 2
	pdfQuoteNumberTie    = .01
	pdfQuoteIdentifier   = `[A-Za-z]?[0-9]+(?:[.-][0-9]+)*[A-Za-z]?`
)

var (
	pdfQuoteFigureCaption = regexp.MustCompile(`(?i)^(?:figure|fig\.?|图)\s*(` + pdfQuoteIdentifier + `)`)
	pdfQuoteTableCaption  = regexp.MustCompile(`(?i)^(?:table|表)\s*(` + pdfQuoteIdentifier + `)`)
	pdfQuoteFormulaTag    = regexp.MustCompile(`^` + pdfQuoteIdentifier + `$`)
)

func locatePDFQuote(layout layoutManifest, blockID string) pdfQuoteLocation {
	blocks := layout.Blocks
	target := slices.IndexFunc(blocks, func(block PDFBlock) bool { return block.ID == blockID })
	if target < 0 {
		return pdfQuoteLocation{}
	}
	anchor := blocks[target]
	page := anchor.Page
	parsed := make(map[int]bool, len(layout.ParsedPages))
	for _, p := range layout.ParsedPages {
		parsed[p] = true
	}
	continuous := func(current, previous, direction int) bool {
		return current == previous || (current == previous+direction &&
			(len(parsed) == 0 || (parsed[previous] && parsed[current])))
	}

	var location pdfQuoteLocation
	previousPage := page
	for i := target - 1; i >= 0; i-- {
		block := blocks[i]
		if !continuous(block.Page, previousPage, -1) {
			break
		}
		previousPage = block.Page
		if !pdfQuoteSharesColumn(anchor, block) {
			continue
		}
		if block.Label == "paragraph_title" {
			location.Section = strings.Join(strings.Fields(block.Text), " ")
			break
		}
		if block.Page >= page-1 && len(location.Nearby) < pdfQuoteProsePerSide && pdfQuoteProse(block) {
			location.Nearby = append(location.Nearby, block)
		}
	}
	slices.Reverse(location.Nearby)
	previousPage = page
	after := 0
	for i := target + 1; i < len(blocks) && after < pdfQuoteProsePerSide; i++ {
		block := blocks[i]
		if block.Page > page+1 || !continuous(block.Page, previousPage, 1) {
			break
		}
		previousPage = block.Page
		if !pdfQuoteSharesColumn(anchor, block) {
			continue
		}
		if block.Label == "paragraph_title" {
			break
		}
		if pdfQuoteProse(block) {
			location.Nearby = append(location.Nearby, block)
			after++
		}
	}

	switch anchor.Label {
	case "chart", "image":
		location.Number = pdfQuoteCaptionNumber(anchor.Caption, pdfQuoteFigureCaption)
	case "table":
		location.Number = pdfQuoteCaptionNumber(anchor.Caption, pdfQuoteTableCaption)
	case "display_formula":
		start, end := target, target+1
		for start > 0 && blocks[start-1].Page == page {
			start--
		}
		for end < len(blocks) && blocks[end].Page == page {
			end++
		}
		location.Number = pdfQuoteFormulaNumber(blocks[start:end], target-start)
	}
	return location
}

func pdfQuoteSharesColumn(anchor, block PDFBlock) bool {
	if anchor.Page != block.Page || !pdfQuoteHasBounds(anchor) || !pdfQuoteHasBounds(block) {
		return true
	}
	a, b := anchor.Bounds, block.Bounds
	// Use the processor's horizontal-overlap rule. The smaller width allows
	// narrow equations and spanning headings to participate in either column.
	overlap := min(a.X+a.Width, b.X+b.Width) - max(a.X, b.X)
	return overlap >= .6*min(a.Width, b.Width)
}

func pdfQuoteProse(block PDFBlock) bool {
	return block.Label == "text" && block.Image == "" && strings.TrimSpace(block.Text) != ""
}

func pdfQuoteCaptionNumber(caption string, pattern *regexp.Regexp) string {
	caption = strings.Join(strings.Fields(caption), " ")
	match := pattern.FindStringSubmatch(caption)
	if len(match) == 0 {
		return ""
	}
	if suffix := caption[len(match[0]):]; suffix != "" {
		first, _ := utf8.DecodeRuneInString(suffix)
		if !strings.ContainsRune(" .:：。,—–-(", first) {
			return ""
		}
	}
	return match[1]
}

func pdfQuoteFormulaNumber(page []PDFBlock, target int) string {
	formula := page[target]
	best, runnerUp := math.Inf(1), math.Inf(1)
	var result string
	geometricCandidate := false
	for _, block := range page {
		number := pdfQuoteNumberText(block)
		if number == "" {
			continue
		}
		distance, aligned := pdfQuoteFormulaDistance(formula, block)
		if !aligned {
			continue
		}
		geometricCandidate = true
		if pdfQuoteHasCloserFormula(page, target, block, distance) {
			continue
		}
		if distance < best {
			best, runnerUp, result = distance, best, number
		} else if distance < runnerUp {
			runnerUp = distance
		}
	}
	if geometricCandidate {
		if result != "" && runnerUp-best >= pdfQuoteNumberTie {
			return result
		}
		return ""
	}
	// Old layouts may lack bounds. In that case, an immediate number is
	// usable only when it could not equally belong to the formula on its far side.
	for _, direction := range []int{-1, 1} {
		index := target + direction
		if index < 0 || index >= len(page) || (pdfQuoteHasBounds(formula) && pdfQuoteHasBounds(page[index])) {
			continue
		}
		number := pdfQuoteNumberText(page[index])
		other := index + direction
		if number == "" || (other >= 0 && other < len(page) && page[other].Label == "display_formula") {
			continue
		}
		if result != "" {
			return ""
		}
		result = number
	}
	return result
}

func pdfQuoteNumberText(block PDFBlock) string {
	if block.Label != "formula_number" {
		return ""
	}
	number := strings.TrimSpace(block.Text)
	if (strings.HasPrefix(number, "(") && strings.HasSuffix(number, ")")) ||
		(strings.HasPrefix(number, "（") && strings.HasSuffix(number, "）")) {
		_, start := utf8.DecodeRuneInString(number)
		_, end := utf8.DecodeLastRuneInString(number)
		number = strings.TrimSpace(number[start : len(number)-end])
	}
	if pdfQuoteFormulaTag.MatchString(number) {
		return number
	}
	return ""
}

func pdfQuoteHasCloserFormula(page []PDFBlock, target int, number PDFBlock, targetDistance float64) bool {
	for i, block := range page {
		if i != target && block.Label == "display_formula" {
			if distance, aligned := pdfQuoteFormulaDistance(block, number); aligned && distance < targetDistance+pdfQuoteNumberTie {
				return true
			}
		}
	}
	return false
}

func pdfQuoteHasBounds(block PDFBlock) bool {
	return block.Bounds.Width > 0 && block.Bounds.Height > 0
}

func pdfQuoteFormulaDistance(formula, number PDFBlock) (float64, bool) {
	if !pdfQuoteHasBounds(formula) || !pdfQuoteHasBounds(number) {
		return 0, false
	}
	f, n := formula.Bounds, number.Bounds
	gap := n.X - (f.X + f.Width)
	overlap := min(f.Y+f.Height, n.Y+n.Height) - max(f.Y, n.Y)
	if gap < -.01 || gap > .25 || overlap < .4*min(f.Height, n.Height) {
		return 0, false
	}
	return max(0, gap) + math.Abs((f.Y+f.Height/2)-(n.Y+n.Height/2)), true
}
