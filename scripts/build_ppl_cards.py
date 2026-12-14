"""Refresh the checked-in study PDF and first sample. The website build needs neither dependency.

Run python3 scripts/build_ppl_cards.py --fonts /path/to/liberation/fonts
with ReportLab and Poppler's pdftoppm installed. Check the source edition before republishing.
"""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import letter
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

ROOT = Path(__file__).resolve().parents[1]
INK, BODY, MUTED, GOLD, RULE, PAPER = map(
    HexColor, ("#102736", "#1B303B", "#445964", "#83551F", "#B5C1C5", "#F4F1E9"))
W, H = letter
L, R = 42, W - 42
EDITION = datetime(2026, 12, 12, 12, tzinfo=timezone.utc)


def write(c, x, top, text, font="Sans", size=11, color=BODY, *, right=False, track=0):
    width = pdfmetrics.stringWidth(text, font, size) + track * (len(text) - 1)
    start = x - width if right else x
    assert start >= L - .1 and start + width <= R + .1, text
    line = c.beginText(start, H - top)
    line.setFont(font, size)
    line.setCharSpace(track)
    line.setFillColor(color)
    line.textOut(text)
    line.setCharSpace(0)
    c.drawText(line)
    return width


def paragraph(c, x, top, text, *, end=R, size=11, leading=14.2, font="Sans", color=BODY):
    for line in simpleSplit(text, font, size, end - x):
        write(c, x, top, line, font, size, color)
        top += leading
    return top


def rule(c, top, x=L, end=R, color=RULE, weight=.55):
    c.setStrokeColor(color)
    c.setLineWidth(weight)
    c.line(x, H - top, end, H - top)


def label(c, x, top, text):
    write(c, x, top, text, "Bold", 8.8, GOLD, track=1.2)


def link(c, x, top, text, dest, *, right=False):
    width = write(c, x, top, text, "Bold", 10, INK, right=right)
    start = x - width if right else x
    rule(c, top + 3, start, start + width, GOLD, .8)
    rect = (start, H - top - 7, start + width, H - top + 12)
    if dest.startswith("https://"):
        c.linkURL(dest, rect, thickness=0)
    else:
        c.linkRect(text, dest, rect, relative=0, thickness=0)


def frame(c, page, title):
    c.bookmarkPage(str(page))
    c.addOutlineEntry(title, str(page))
    c.saveState()
    c.translate(L, H - 45)
    c.scale(.57, .57)
    c.setStrokeColor(GOLD)
    c.setLineWidth(2.6)
    for edge, y in [(0, 22), (4, 16), (9, 10)]:
        c.line(edge, y, 18, y)
        c.line(42, y, 60-edge, y)
    c.circle(30, 16, 10)
    arrow = c.beginPath()
    arrow.moveTo(30, 23)
    for xy in [(36, 11), (30, 14), (24, 11)]:
        arrow.lineTo(*xy)
    arrow.close()
    c.setFillColor(GOLD)
    c.drawPath(arrow, fill=1, stroke=0)
    c.restoreState()
    write(c, L + 43, 39, "NICK RAE", "Bold", 10.5, INK, track=1.9)
    write(c, R, 39, "PRIVATE PILOT   /   ORAL PRACTICE", "Bold", 9, GOLD, right=True, track=1)
    rule(c, 54, color=INK, weight=.9)
    rule(c, 743)
    write(c, L, 760, "Study aid only   /   " + EDITION.strftime("%b %d, %Y"), "Sans", 9, MUTED)
    write(c, R, 760, f"{page}   /   6", "Bold", 9, INK, right=True)


def questions(c, cards):
    frame(c, 1, "Practice questions")
    write(c, L, 94, "Five checkride scenarios", "Serif", 36, INK)
    write(c, L, 117, "Take 60 seconds per scenario. Say the rule, the risk and what you would do.", "Bold", 11.5)
    write(c, L, 134, "Then try the two follow-ups for each. Tap a page number to check your answer or print this sheet on its own.", size=10.5)
    for i, card in enumerate(cards, 1):
        y = 151 + (i - 1) * 107
        rule(c, y)
        write(c, L, y + 27, f"{i:02}", "Serif", 22, GOLD)
        write(c, L + 40, y + 23, card["title"], "Serif", 17, INK)
        link(c, R, y + 22, f"Answer p. {i + 1}", str(i + 1), right=True)
        end = paragraph(c, L + 40, y + 41, card["prompt"], size=10.8, leading=13.3)
        for n, (question, _) in enumerate(card["followups"]):
            baseline = end + 2 + n * 13
            write(c, L + 40, baseline, "AB"[n], "Bold", 9, GOLD)
            write(c, L + 55, baseline, question, "Sans", 10.4, INK)
        assert baseline <= y + 99, (card["title"], baseline - y)
    rule(c, 686)
    end = paragraph(c, L, 701,
                    "Practice prompts only. These examples carry no FAA approval, instructor endorsement or assurance of a checkride result. "
                    "For flight decisions, check current regulations, the aircraft POH/AFM, charts and NOTAMs with your instructor. "
                    "These examples cannot replace flight instruction, legal advice or a complete preflight or eligibility check.",
                    size=9.5, leading=12, color=MUTED)
    assert end <= 742
    c.showPage()


def answer(c, i, card):
    frame(c, i + 1, f"{i:02}   {card['title']}")
    label(c, L, 76, f"SCENARIO {i:02}   /   SAMPLE ANSWER")
    write(c, L, 112, card["title"], "Serif", 32, INK)
    top = paragraph(c, L, 136, card["prompt"], size=12.1, leading=16)
    for title in ("rule", "risk", "action"):
        rule(c, top + 4)
        label(c, L, top + 24, title.upper())
        top = paragraph(c, L + 75, top + 24, card[title], size=11.35, leading=14.7)
    rule(c, top + 5)
    label(c, L, top + 25, "FOLLOW-UP QUESTIONS")
    top += 48
    for n, (question, response) in enumerate(card["followups"]):
        write(c, L, top, "AB"[n], "Bold", 10.5, GOLD)
        write(c, L + 23, top, question, "Bold", 11.3, INK)
        top = paragraph(c, L + 23, top + 16, response, size=11, leading=14.3) + 10
    trap = simpleSplit(card["trap"], "Sans", 10.8, R - L - 32)
    height = 36 + len(trap) * 14
    c.setFillColor(PAPER)
    c.rect(L, H - top - height, R - L, height, fill=1, stroke=0)
    c.setFillColor(GOLD)
    c.rect(L, H - top - height, 2.5, height, fill=1, stroke=0)
    label(c, L + 16, top + 18, "COMMON TRAP")
    paragraph(c, L + 16, top + 35, card["trap"], end=R-16, size=10.8, leading=14)
    limit = 650 if i == 5 else 686
    assert top + height < limit, (card["title"], top + height, limit)
    if i == 5:
        link(c, L, 668, "Try the Private Pilot workbook sample", "https://nickrae.net/aviation-workbooks/private-pilot/#preview")
    rule(c, 690)
    link(c, L, 709, "eCFR   /   " + card["ref"], card["url"])
    link(c, R, 709, "Back to questions", "1", right=True)
    write(c, L, 728, f"Source checked {EDITION:%b %d, %Y}. Review the current rule with your instructor.", "Sans", 9.5, MUTED)
    c.showPage()


def build(fonts, out):
    for name, face in [("Sans", "Sans-Regular"), ("Bold", "Sans-Bold"), ("Serif", "Serif-Regular")]:
        pdfmetrics.registerFont(TTFont(name, str(fonts / f"Liberation{face}.ttf")))
    cards = json.loads((ROOT / "data/ppl-cards.json").read_text())
    assert len(cards) == 5 and all(len(card["followups"]) == 2 for card in cards)
    pdf = out / "free-ppl-oral-scenario-cards.pdf"
    preview = out / "workbooks/previews/ppl-oral-card-01"
    preview.parent.mkdir(parents=True, exist_ok=True)
    os.environ["SOURCE_DATE_EPOCH"] = str(int(EDITION.timestamp()))
    c = Canvas(str(pdf), pagesize=letter, invariant=True, pageCompression=1, lang="en-US")
    c.setTitle("Private pilot oral practice | 5 scenarios and 10 follow-up questions")
    c.setAuthor("Nick Rae")
    c.setCreator("Nick Rae Aviation")
    c.setSubject("Printable private pilot oral practice with sample answers and links to the eCFR.")
    questions(c, cards)
    for i, card in enumerate(cards, 1):
        answer(c, i, card)
    c.save()
    subprocess.run(["pdftoppm", "-f", "2", "-l", "2", "-singlefile", "-r", "120",
                    "-png", str(pdf), str(preview)], check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fonts", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=ROOT / "assets")
    args = parser.parse_args()
    build(args.fonts, args.out)
