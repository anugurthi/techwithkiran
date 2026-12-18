#!/usr/bin/env python3
"""
Rebuild the Visa Sponsors data from the official DETE employment-permit statistics.

Source: Irish Department of Enterprise, Tourism and Employment
        https://enterprise.gov.ie/en/what-we-do/workplace-and-skills/employment-permits/statistics/

For every year it finds the four published .xlsx files (permits issued to
companies, by sector, by county, by nationality), parses them, validates them and
writes:

    data/permits/companies.json       [{year, company, permitsIssued}]
    data/permits/permit-stats.json    [{year, dimension, category, permitsIssued}]
    data/permits/data-manifest.json   provenance + which year is still in progress

The output is deterministic (no timestamps), so re-running with unchanged source
files produces no git diff.

Validation is strict on purpose. Every file is reconciled against its own
"Grand Total" row, and the four files of a year must agree with each other. If
anything fails, NOTHING is written and the script exits non-zero, so a bad
parse can never reach the live site.

Usage:
    python scripts/update_permits.py                       # download + rebuild
    python scripts/update_permits.py --source-dir ./xlsx   # use already-downloaded files
    python scripts/update_permits.py --check               # validate only, write nothing

Requires: pip install -r scripts/requirements.txt  (openpyxl)
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import re
import sys
import unicodedata
import urllib.error
import urllib.request
from collections import defaultdict
from pathlib import Path

import openpyxl

BASE = "https://enterprise.gov.ie"
YEAR_PAGE = BASE + "/en/publications/employment-permit-statistics-{year}.html"
FIRST_YEAR = 2020
USER_AGENT = "techwithkiran-permit-data-updater/1.0 (+https://anugurthi.github.io/techwithkiran/)"

OUT_DIR = Path(__file__).resolve().parent.parent / "data" / "permits"

KINDS = ("companies", "sector", "county", "nationality")
MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July",
               "August", "September", "October", "November", "December"]

# Words DETE puts in header cells or total rows; never real employers/categories.
HEADER_LABELS = {"employer name", "economic sector", "nationality", "county", "sector"}
TOTAL_LABELS = {"grand total", "total"}

# Legal-form words ignored when deciding whether two spellings are one employer.
LEGAL_SUFFIXES = [
    ["designated", "activity", "company"], ["unlimited", "company"],
    ["company", "limited", "by", "guarantee"], ["public", "limited", "company"],
    ["limited"], ["ltd"], ["uc"], ["dac"], ["plc"], ["clg"], ["teo"], ["teoranta"],
]


# DETE's own files are occasionally off by a handful of permits (their 2020
# company sheet is 19 permits, 0.12%, short of its own Grand Total). Differences
# up to this fraction are reported as warnings; anything larger stops the run.
TOLERANCE = 0.005


class ValidationError(Exception):
    pass


def within_tolerance(a: int, b: int) -> bool:
    return abs(a - b) <= max(5, TOLERANCE * max(a, b))


# --------------------------------------------------------------------------- #
# Fetching
# --------------------------------------------------------------------------- #

def http_get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return resp.read()


def classify(filename: str) -> str | None:
    name = filename.lower()
    if "compan" in name:
        return "companies"
    for kind in ("sector", "county", "nationality"):
        if kind in name:
            return kind
    return None


def discover_files(year: int) -> dict[str, str]:
    """Return {kind: absolute url} by reading the year's publication page.

    File names are not stable between years (DETE added an "employment-" prefix
    in 2026), so we read the links instead of guessing URLs."""
    html = http_get(YEAR_PAGE.format(year=year)).decode("utf-8", "replace")
    found: dict[str, str] = {}
    for href in re.findall(r'href="([^"]+\.xlsx)"', html, flags=re.I):
        kind = classify(href.rsplit("/", 1)[-1])
        if kind and kind not in found:
            found[kind] = href if href.startswith("http") else BASE + href
    return found


# --------------------------------------------------------------------------- #
# Parsing
# --------------------------------------------------------------------------- #

def clean_text(value) -> str:
    return re.sub(r"\s+", " ", str(value).replace("\xa0", " ")).strip()


def is_number(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def load_rows(path: Path) -> list[tuple]:
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    return [tuple(r) for r in wb.worksheets[0].iter_rows(values_only=True)]


def month_of(text) -> int | None:
    """1-12 if the header text is a month ('Jan', 'January', 'Permits Issued Jan')."""
    if not isinstance(text, str):
        return None
    for token in re.findall(r"[a-z]+", text.lower()):
        if token[:3] in MONTHS and (len(token) == 3 or MONTH_NAMES[MONTHS.index(token[:3])].lower() == token):
            return MONTHS.index(token[:3]) + 1
    return None


def parse_wide(path: Path) -> dict:
    """Parse a 'one row per label, one column per month + total' sheet.

    Used for the company and sector files. The layout moves around between
    years (header in row 0 or row 2, total in column 1 or the last column), so
    the layout is detected from the header text and then proven by reconciling
    the rows with the sheet's own Grand Total row."""
    rows = load_rows(path)
    head = rows[:6]
    width = max(len(r) for r in rows)

    # Total column: a header cell that says "Grand Total" / "... Total" (not col 0).
    total_col = None
    for r in head:
        for i, cell in enumerate(r):
            if i > 0 and isinstance(cell, str) and cell.strip().lower().endswith("total"):
                total_col = i
                break
        if total_col is not None:
            break
    if total_col is None:
        raise ValidationError(f"{path.name}: cannot find a Grand Total column")

    month_cols: dict[int, int] = {}  # column index -> month number
    for r in head:
        for i, cell in enumerate(r):
            m = month_of(cell)
            if m and i != total_col and i not in month_cols:
                month_cols[i] = m

    entries: list[tuple[str, int]] = []
    month_checks = 0
    grand_total = None
    grand_months: dict[int, int] = {}
    for r in rows:
        name = r[0] if r else None
        if not isinstance(name, str) or not name.strip():
            continue
        label = clean_text(name).lower()
        if label in HEADER_LABELS:
            continue
        value = r[total_col] if total_col < len(r) else None
        if label in TOTAL_LABELS:
            grand_total = int(value)
            grand_months = {m: int(r[i]) for i, m in month_cols.items() if i < len(r) and is_number(r[i])}
            continue
        if not is_number(value):
            continue
        entries.append((name, int(value)))
        if month_cols:
            msum = sum(int(r[i]) for i in month_cols if i < len(r) and is_number(r[i]))
            if msum != int(value):
                month_checks += 1

    if grand_total is None:
        raise ValidationError(f"{path.name}: no Grand Total row found")
    return {"entries": entries, "grand_total": grand_total, "grand_months": grand_months,
            "row_month_mismatches": month_checks}


def parse_issued(path: Path) -> dict:
    """Parse the county / nationality sheets: label column + an 'Issued' column."""
    rows = load_rows(path)
    issued_col = None
    for r in rows[:6]:
        for i, cell in enumerate(r):
            if isinstance(cell, str) and cell.strip().lower() == "issued":
                issued_col = i
                break
        if issued_col is not None:
            break
    if issued_col is None:
        raise ValidationError(f"{path.name}: cannot find an 'Issued' column")

    entries, grand_total = [], None
    for r in rows:
        name = r[0] if r else None
        if not isinstance(name, str) or not name.strip():
            continue
        label = clean_text(name).lower()
        if label in HEADER_LABELS:
            continue
        value = r[issued_col] if issued_col < len(r) else None
        if label in TOTAL_LABELS:
            grand_total = int(value)
            continue
        if is_number(value):  # blank 'Issued' means zero issued (refusals only)
            entries.append((name, int(value)))
    if grand_total is None:
        raise ValidationError(f"{path.name}: no Grand Total row found")
    return {"entries": entries, "grand_total": grand_total, "grand_months": {}, "row_month_mismatches": 0}


def parse_file(kind: str, path: Path) -> dict:
    return parse_issued(path) if kind in ("county", "nationality") else parse_wide(path)


# --------------------------------------------------------------------------- #
# Name handling (this is where duplicates come from)
# --------------------------------------------------------------------------- #

def display_name(raw: str) -> str:
    """Tidy a name for display: whitespace, stray leading punctuation (e.g. '·')."""
    name = clean_text(raw)
    name = re.sub(r"^[^\w(]+", "", name, flags=re.UNICODE)
    return name or clean_text(raw)


def merge_key(raw: str) -> str:
    """Key under which spellings of one employer collapse together.

    'Dunnes Stores', ' DUNNES STORES LTD' and 'Dunnes Stores Unlimited Company'
    all map to 'dunnes stores'. Only case, punctuation, '&'/'and' and the legal
    form at the END of the name are ignored, so different companies that merely
    share a prefix stay separate."""
    text = unicodedata.normalize("NFKD", display_name(raw)).casefold()
    text = text.replace("&", " and ")
    text = re.sub(r"[^\w\s]", " ", text)
    tokens = text.split()
    changed = True
    while changed and tokens:
        changed = False
        for suffix in LEGAL_SUFFIXES:
            n = len(suffix)
            if len(tokens) > n and tokens[-n:] == suffix:
                tokens = tokens[:-n]
                changed = True
    return " ".join(tokens) or clean_text(raw).casefold()


# Countries DETE renamed or spelled differently between years. Kept explicit
# (rather than fuzzy) so a wrong merge is impossible.
NATIONALITY_ALIASES = {
    "Turkey": "Türkiye",
    "Ivory Coast": "Côte d'Ivoire",
    "Cote d'Ivoire": "Côte d'Ivoire",
    "Macedonia, The Former Yugoslav Republic of": "North Macedonia",
}


SECTOR_ALIASES = {
    "E - Water Supply Waste Management & Remedial Activ":
        "E - Water Supply - Sewerage Waste Management & Remedial Activities",
}


def category_name(raw: str) -> str:
    text = clean_text(raw)
    text = re.sub(r"\s*-\s*", " - ", text)
    text = re.sub(r"\s+,", ",", text)
    return SECTOR_ALIASES.get(text) or NATIONALITY_ALIASES.get(text, text)


def loose_key(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.casefold().replace("&", "and"))


def canonical_sectors(names_by_year: dict[int, set[str]]) -> dict[str, str]:
    """Map older, truncated sector names to the full name used in the newest year.

    Older DETE files cut long names short ('...Electronics & Optica'). A short name
    is mapped only when it is a prefix of exactly one current name."""
    newest = names_by_year[max(names_by_year)]
    refs = {loose_key(n): n for n in newest}
    mapping: dict[str, str] = {}
    for names in names_by_year.values():
        for name in names:
            key = loose_key(name)
            if key in refs:
                mapping[name] = refs[key]
                continue
            hits = [full for k, full in refs.items() if k.startswith(key)]
            if len(hits) == 1:
                mapping[name] = hits[0]
    return mapping


# --------------------------------------------------------------------------- #
# Build + validate
# --------------------------------------------------------------------------- #

def build_companies(per_year: dict[int, list[tuple[str, int]]]):
    """Merge duplicates and return (rows, report)."""
    # key -> year -> permits; and spelling votes for the display name
    totals: dict[str, dict[int, int]] = defaultdict(lambda: defaultdict(int))
    spellings: dict[str, dict[str, tuple[int, int]]] = defaultdict(dict)  # key -> name -> (latest year, permits)
    raw_rows = 0
    same_year_merges = []
    seen_in_year: dict[tuple[int, str], list[str]] = defaultdict(list)

    for year, entries in sorted(per_year.items()):
        for raw, permits in entries:
            raw_rows += 1
            key = merge_key(raw)
            totals[key][year] += permits
            seen_in_year[(year, key)].append(display_name(raw))
            name = display_name(raw)
            prev = spellings[key].get(name, (0, 0))
            spellings[key][name] = (max(prev[0], year), prev[1] + permits)

    for (year, key), names in seen_in_year.items():
        if len(names) > 1:
            same_year_merges.append({"year": year, "names": names})

    def pick(key: str) -> str:
        # Prefer the spelling used most recently, then the most permits, then A-Z.
        return sorted(spellings[key].items(), key=lambda kv: (-kv[1][0], -kv[1][1], kv[0]))[0][0]

    rows = []
    variants = 0
    for key in sorted(totals, key=lambda k: pick(k).casefold()):
        if len(spellings[key]) > 1:
            variants += 1
        name = pick(key)
        for year in sorted(totals[key]):
            if totals[key][year] > 0:
                rows.append({"year": year, "company": name, "permitsIssued": totals[key][year]})
    report = {
        "raw_rows": raw_rows,
        "employers": len(totals),
        "employers_with_multiple_spellings": variants,
        "same_year_duplicate_groups": len(same_year_merges),
        "same_year_examples": same_year_merges[:10],
    }
    return rows, report


def build_stats(parsed: dict[tuple[int, str], dict]):
    sector_names: dict[int, set[str]] = defaultdict(set)
    for (year, kind), data in parsed.items():
        if kind == "sector":
            sector_names[year] |= {category_name(n) for n, _ in data["entries"]}
    sector_map = canonical_sectors(sector_names)
    rows = []
    for (year, kind), data in sorted(parsed.items()):
        if kind == "companies":
            continue
        agg: dict[str, int] = defaultdict(int)
        for raw, permits in data["entries"]:
            cat = category_name(raw)
            if kind == "sector":
                cat = sector_map.get(cat, cat)
            agg[cat] += permits
        for cat in sorted(agg):
            if agg[cat] > 0:
                rows.append({"year": year, "dimension": kind, "category": cat, "permitsIssued": agg[cat]})
    return rows


def validate(parsed: dict[tuple[int, str], dict], years: list[int]) -> list[str]:
    """Raise ValidationError on hard failures; return soft warnings."""
    warnings: list[str] = []
    errors: list[str] = []

    for (year, kind), data in sorted(parsed.items()):
        total = sum(v for _, v in data["entries"])
        if total != data["grand_total"]:
            msg = f"{year} {kind}: rows add up to {total:,} but the file's Grand Total is {data['grand_total']:,}"
            if within_tolerance(total, data["grand_total"]):
                warnings.append(msg + " (within tolerance, source file is internally inconsistent)")
            else:
                errors.append(msg)
        if data["row_month_mismatches"]:
            warnings.append(f"{year} {kind}: {data['row_month_mismatches']} rows where the row total differs from the sum of its months (row total used)")

    for year in years:
        totals = {k: parsed[(year, k)]["grand_total"] for k in KINDS if (year, k) in parsed}
        if totals and not all(within_tolerance(a, b) for a in totals.values() for b in totals.values()):
            errors.append(f"{year}: the four files disagree on the grand total: {totals}")
        comp = parsed.get((year, "companies"))
        if comp and len(comp["entries"]) < 500:
            errors.append(f"{year}: only {len(comp['entries'])} employers parsed, expected thousands")
    if errors:
        raise ValidationError("\n  ".join(["Validation failed:"] + errors))
    return warnings


def check_against_previous(out_dir: Path, manifest: dict) -> None:
    """Compare with the data already committed, so an unattended run cannot publish nonsense.

    Completed years should hardly ever change (DETE only makes tiny corrections), and a
    year-to-date total can only grow. A big move either way means the source layout
    changed or the parse went wrong, so refuse instead of publishing it."""
    old_path = out_dir / "data-manifest.json"
    if not old_path.exists():
        return
    old = json.loads(old_path.read_text(encoding="utf-8"))
    new_by_year = {y["year"]: y for y in manifest["years"]}
    errors = []
    for y in old["years"]:
        n = new_by_year.get(y["year"])
        if n is None:
            errors.append(f"{y['year']} is in the committed data but missing from the new data")
        elif not y["partial"]:
            if abs(n["permitsIssued"] - y["permitsIssued"]) > max(50, 0.02 * y["permitsIssued"]):
                errors.append(f"{y['year']} (complete) changed from {y['permitsIssued']:,} to {n['permitsIssued']:,} permits, more than 2%")
        elif n["partial"] and n["permitsIssued"] < 0.98 * y["permitsIssued"]:
            errors.append(f"{y['year']} year-to-date fell from {y['permitsIssued']:,} to {n['permitsIssued']:,} permits")
    if errors:
        raise ValidationError("\n  ".join(["New data disagrees with the committed data:"] + errors))


def through_month(parsed: dict[tuple[int, str], dict], year: int) -> int:
    months = parsed[(year, "companies")]["grand_months"]
    active = [m for m, v in months.items() if v > 0]
    return max(active) if active else 12


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #

def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_json(path: Path, obj) -> None:
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--source-dir", type=Path, help="use xlsx files already in this folder instead of downloading")
    ap.add_argument("--download-dir", type=Path, default=Path("/tmp/dete-xlsx"), help="where downloads are kept")
    ap.add_argument("--out", type=Path, default=OUT_DIR)
    ap.add_argument("--check", action="store_true", help="validate only, write nothing")
    ap.add_argument("--last-year", type=int, default=dt.date.today().year)
    args = ap.parse_args()

    paths: dict[tuple[int, str], Path] = {}
    urls: dict[tuple[int, str], str] = {}
    years: list[int] = []

    for year in range(FIRST_YEAR, args.last_year + 1):
        if args.source_dir:
            local = {classify(p.name): p for p in args.source_dir.glob(f"*{year}.xlsx") if classify(p.name)}
            found = {k: str(v) for k, v in local.items()}
        else:
            try:
                found = discover_files(year)
            except urllib.error.HTTPError as e:
                if year == args.last_year and e.code == 404:
                    print(f"{year}: no publication page yet, skipping")
                    continue
                raise
        missing = [k for k in KINDS if k not in found]
        if missing:
            if year == args.last_year:
                print(f"{year}: incomplete publication (missing {missing}), skipping")
                continue
            raise ValidationError(f"{year}: missing files {missing}")
        years.append(year)
        for kind in KINDS:
            if args.source_dir:
                paths[(year, kind)] = Path(found[kind])
            else:
                args.download_dir.mkdir(parents=True, exist_ok=True)
                dest = args.download_dir / found[kind].rsplit("/", 1)[-1]
                dest.write_bytes(http_get(found[kind]))
                paths[(year, kind)] = dest
                urls[(year, kind)] = found[kind]

    parsed = {key: parse_file(key[1], path) for key, path in paths.items()}
    warnings = validate(parsed, years)

    companies, report = build_companies({y: parsed[(y, "companies")]["entries"] for y in years})
    stats = build_stats(parsed)

    latest = max(years)
    last_month = through_month(parsed, latest)
    manifest = {
        "source": "Department of Enterprise, Tourism and Employment - Employment Permit Statistics",
        "sourceUrl": "https://enterprise.gov.ie/en/what-we-do/workplace-and-skills/employment-permits/statistics/",
        "years": [
            {
                "year": y,
                "permitsIssued": parsed[(y, "companies")]["grand_total"],
                "employers": len({merge_key(n) for n, v in parsed[(y, "companies")]["entries"] if v > 0}),
                "partial": y == latest and last_month < 12,
                "throughMonth": last_month if y == latest else 12,
                "throughMonthName": MONTH_NAMES[(last_month if y == latest else 12) - 1],
                "files": {k: {"url": urls.get((y, k)), "sha256": sha256(paths[(y, k)])} for k in KINDS},
            }
            for y in years
        ],
        "latestYear": latest,
        "latestYearPartial": last_month < 12,
        "latestThroughMonth": last_month,
        "latestThroughMonthName": MONTH_NAMES[last_month - 1],
    }

    check_against_previous(args.out, manifest)

    print(f"Years: {years[0]}-{years[-1]}   employers: {report['employers']:,}   company rows: {len(companies):,}")
    for y in manifest["years"]:
        flag = f" (year to date, through {y['throughMonthName']})" if y["partial"] else ""
        print(f"  {y['year']}: {y['permitsIssued']:>7,} permits  {y['employers']:>6,} employers{flag}")
    print(f"Spellings merged: {report['employers_with_multiple_spellings']:,} employers had >1 spelling; "
          f"{report['same_year_duplicate_groups']:,} same-year duplicate groups summed")
    for w in warnings:
        print("warning:", w)

    if args.check:
        print("Check passed. Nothing written.")
        return 0

    args.out.mkdir(parents=True, exist_ok=True)
    write_json(args.out / "companies.json", companies)
    write_json(args.out / "permit-stats.json", stats)
    write_json(args.out / "data-manifest.json", manifest)
    print(f"Wrote {args.out}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except ValidationError as e:
        print(f"\nERROR: {e}", file=sys.stderr)
        sys.exit(1)
