package interleaf

import (
	"fmt"
	"slices"
	"testing"
)

func quoteLocationBlock(page, order int, label, text string, x, y, width, height float64) PDFBlock {
	block := PDFBlock{ID: fmt.Sprintf("p%d-b%d", page, order), Page: page, Label: label, Text: text}
	block.Bounds.X, block.Bounds.Y, block.Bounds.Width, block.Bounds.Height = x, y, width, height
	return block
}

func quoteLocationNearbyIDs(location pdfQuoteLocation) []string {
	var ids []string
	for _, block := range location.Nearby {
		ids = append(ids, block.ID)
	}
	return ids
}

func TestLocatePDFQuoteFindsDisplayNumberAndNearbySectionProse(t *testing.T) {
	blocks := []PDFBlock{
		quoteLocationBlock(4, 2, "paragraph_title", " 3.2  Commit protocol\n", .08, .22, .36, .03),
		quoteLocationBlock(4, 3, "text", "Older paragraph.", .08, .26, .36, .03),
		quoteLocationBlock(4, 4, "text", "The protocol validates the incoming set.", .08, .30, .36, .04),
		quoteLocationBlock(4, 5, "text", "The commit condition is expressed below.", .08, .35, .36, .05),
		quoteLocationBlock(4, 6, "display_formula", "", .13, .42, .22, .04),
		quoteLocationBlock(4, 7, "formula_number", "(1)", .45, .435, .025, .018),
		quoteLocationBlock(4, 8, "text", "The next sentence explains the condition.", .08, .48, .36, .05),
		quoteLocationBlock(4, 9, "paragraph_title", "3.3 Results", .08, .55, .36, .025),
		quoteLocationBlock(4, 10, "text", "Different section.", .08, .61, .36, .03),
	}
	location := locatePDFQuote(layoutManifest{Pages: 8, Blocks: blocks}, "p4-b6")
	if location.Section != "3.2 Commit protocol" || location.Number != "1" || !slices.Equal(quoteLocationNearbyIDs(location), []string{"p4-b4", "p4-b5", "p4-b8"}) {
		t.Fatalf("unexpected formula location: %+v", location)
	}
}

func TestLocatePDFQuoteUsesOnlyItsAssociatedCaption(t *testing.T) {
	for _, test := range []struct{ name, label, caption, want string }{
		{"figure", "image", "Figure 12. Latency over time", "12"},
		{"abbreviated figure", "chart", "FIG.\u00a0S4b: Latency over time", "S4b"},
		{"table", "table", "Table 2.3: Observations", "2.3"},
		{"Chinese table", "table", "表 6：观测数据", "6"},
		{"nonmatching table", "table", "Figure 8. Observations", ""},
		{"nonmatching figure", "image", "Table 7. Latency", ""},
		{"inline mention", "chart", "Values compared in Figure 13", ""},
		{"malformed number", "chart", "Figure 2.3foobar", ""},
		{"missing caption", "image", "", ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			asset := quoteLocationBlock(1, 1, test.label, "Table 9. Claim inside the asset", .1, .2, .4, .25)
			asset.Caption = test.caption
			location := locatePDFQuote(layoutManifest{Pages: 1, Blocks: []PDFBlock{asset}}, asset.ID)
			if location.Number != test.want || location.Section != "" {
				t.Fatalf("number = %q, section = %q, want number %q and no section", location.Number, location.Section, test.want)
			}
		})
	}
}

func TestLocatePDFQuotePairsNumbersByGeometryAcrossColumns(t *testing.T) {
	left := quoteLocationBlock(1, 1, "display_formula", "", .15, .42, .16, .04)
	right := quoteLocationBlock(1, 3, "display_formula", "", .60, .42, .16, .04)
	blocks := []PDFBlock{
		left,
		quoteLocationBlock(1, 2, "formula_number", "(9)", .88, .435, .023, .016),
		right,
		quoteLocationBlock(1, 4, "formula_number", "(8)", .42, .432, .023, .016),
	}
	layout := layoutManifest{Pages: 1, Blocks: blocks}
	if leftNumber, rightNumber := locatePDFQuote(layout, left.ID).Number, locatePDFQuote(layout, right.ID).Number; leftNumber != "8" || rightNumber != "9" {
		t.Fatalf("numbers follow neighboring columns incorrectly: left %q, right %q", leftNumber, rightNumber)
	}
}

func TestLocatePDFQuoteIgnoresTheOtherColumnInInterleavedOrder(t *testing.T) {
	blocks := []PDFBlock{
		quoteLocationBlock(4, 1, "paragraph_title", "3.2 Commit protocol", .07, .18, .86, .03),
		quoteLocationBlock(4, 2, "text", "Shared introduction across both columns.", .07, .22, .86, .03),
		quoteLocationBlock(4, 3, "text", "Text before the left-column formula.", .08, .31, .36, .06),
		quoteLocationBlock(4, 4, "paragraph_title", "Unrelated right-column heading", .57, .26, .36, .03),
		quoteLocationBlock(4, 5, "text", "Unrelated right-column premise.", .57, .30, .36, .06),
		quoteLocationBlock(4, 6, "display_formula", "", .22, .42, .08, .04),
		quoteLocationBlock(4, 7, "formula_number", "(1)", .45, .435, .025, .018),
		quoteLocationBlock(4, 8, "text", "Unrelated right-column prose.", .57, .40, .36, .03),
		quoteLocationBlock(4, 9, "paragraph_title", "Next right-column heading", .57, .45, .36, .03),
		quoteLocationBlock(4, 10, "content", "Unrelated table of contents entry.", .08, .47, .36, .01),
		quoteLocationBlock(4, 11, "text", "Left-column formula explanation.", .08, .49, .36, .04),
		quoteLocationBlock(4, 12, "paragraph_title", "3.3 Validation", .08, .54, .36, .03),
		quoteLocationBlock(4, 13, "text", "Text in the following section.", .08, .59, .36, .05),
	}
	location := locatePDFQuote(layoutManifest{Pages: 8, Blocks: blocks}, "p4-b6")
	if location.Section != "3.2 Commit protocol" || location.Number != "1" || !slices.Equal(quoteLocationNearbyIDs(location), []string{"p4-b2", "p4-b3", "p4-b11"}) {
		t.Fatalf("interleaved blocks broke same-column context: %+v", location)
	}
}

func TestLocatePDFQuoteKeepsReadingOrderForMissingBounds(t *testing.T) {
	blocks := []PDFBlock{
		quoteLocationBlock(1, 1, "paragraph_title", "Heading without bounds", 0, 0, 0, 0),
		quoteLocationBlock(1, 2, "text", "Prose without bounds before the figure.", 0, 0, 0, 0),
		quoteLocationBlock(1, 3, "image", "", .22, .32, .28, .19),
		quoteLocationBlock(1, 4, "text", "Prose without bounds after the figure.", 0, 0, 0, 0),
	}
	location := locatePDFQuote(layoutManifest{Pages: 1, Blocks: blocks}, "p1-b3")
	if location.Section != "Heading without bounds" || !slices.Equal(quoteLocationNearbyIDs(location), []string{"p1-b2", "p1-b4"}) {
		t.Fatalf("location removed prose or headings with missing bounds: %+v", location)
	}
}

func TestLocatePDFQuoteOmitsUncertainFormulaNumber(t *testing.T) {
	formula := quoteLocationBlock(1, 2, "display_formula", "", .1, .41, .22, .04)
	for _, test := range []struct {
		name   string
		blocks []PDFBlock
		want   string
	}{
		{"isolated adjacent number without bounds", []PDFBlock{formula, quoteLocationBlock(1, 3, "formula_number", "(3)", 0, 0, 0, 0)}, "3"},
		{"known geometry disagrees", []PDFBlock{formula, quoteLocationBlock(1, 3, "formula_number", "(5)", .44, .6, .02, .02)}, ""},
		{"number lies between two formulas without bounds", []PDFBlock{formula, quoteLocationBlock(1, 3, "formula_number", "(5)", 0, 0, 0, 0), quoteLocationBlock(1, 4, "display_formula", "", .1, .48, .22, .04)}, ""},
		{"geometrically tied formulas", []PDFBlock{quoteLocationBlock(1, 1, "display_formula", "", .12, .411, .20, .039), formula, quoteLocationBlock(1, 3, "formula_number", "(3)", .44, .423, .02, .016)}, ""},
		{"geometrically tied numbers", []PDFBlock{formula, quoteLocationBlock(1, 3, "formula_number", "(3)", .44, .423, .02, .016), quoteLocationBlock(1, 4, "formula_number", "(4)", .442, .423, .02, .016)}, ""},
		{"number block contains ordinary prose", []PDFBlock{formula, quoteLocationBlock(1, 3, "formula_number", "see (3)", .44, .423, .02, .016)}, ""},
		{"number belongs to a different page", []PDFBlock{formula, quoteLocationBlock(2, 1, "formula_number", "(3)", .44, .423, .02, .016)}, ""},
	} {
		t.Run(test.name, func(t *testing.T) {
			location := locatePDFQuote(layoutManifest{Pages: 2, Blocks: test.blocks}, formula.ID)
			if location.Number != test.want || location.Section != "" {
				t.Fatalf("number = %q, section = %q, want number %q and no section", location.Number, location.Section, test.want)
			}
		})
	}
}

func TestLocatePDFQuoteUsesOnlyConsecutiveParsedPages(t *testing.T) {
	const heading = "2. Conditions"
	blocks := []PDFBlock{
		quoteLocationBlock(1, 1, "paragraph_title", heading, .08, .84, .36, .025),
		quoteLocationBlock(1, 2, "text", "Last paragraph in the right column of page one.", .57, .90, .36, .07),
		quoteLocationBlock(2, 1, "chart", "An unrelated chart.", .08, .08, .36, .15),
		quoteLocationBlock(2, 2, "display_formula", "", .13, .26, .22, .04),
		quoteLocationBlock(2, 3, "text", "Same-section prose.", .08, .38, .36, .05),
		quoteLocationBlock(3, 1, "paragraph_title", "3. Validation", .08, .10, .36, .025),
		quoteLocationBlock(3, 2, "text", "New section.", .08, .16, .36, .03),
	}
	connected := locatePDFQuote(layoutManifest{Pages: 3, ParsedPages: []int{1, 2, 3}, Blocks: blocks}, "p2-b2")
	if connected.Section != heading || !slices.Equal(quoteLocationNearbyIDs(connected), []string{"p1-b2", "p2-b3"}) {
		t.Fatalf("section did not continue across adjacent parsed pages: %+v", connected)
	}
	blocks[2].Page, blocks[3].Page, blocks[4].Page = 3, 3, 3
	blocks[2].ID, blocks[3].ID, blocks[4].ID = "p3-b1", "p3-b2", "p3-b3"
	disconnected := locatePDFQuote(layoutManifest{Pages: 3, ParsedPages: []int{1, 3}, Blocks: blocks[:5]}, "p3-b2")
	if disconnected.Section != "" || !slices.Equal(quoteLocationNearbyIDs(disconnected), []string{"p3-b3"}) {
		t.Fatalf("location claims continuity through an unparsed page: %+v", disconnected)
	}
}
