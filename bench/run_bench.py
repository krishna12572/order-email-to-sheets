"""
run_bench.py - compares three ways of reading order emails on the labeled set.

  rule    the project's rule-based parser (src/Parser.js): fast, private, never guesses
  llm     a local LLM through Ollama (default: ELYZA's Llama-3-ELYZA-JP-8B), JSON output
  hybrid  rules first; only emails the rules could not read go to the LLM.
          Replies, change/cancel requests and attachments always stay with a human.

The question it answers: how much work can be automated WITHOUT silent errors?
  automation rate  share of clean emails entered with no human check
  silent errors    emails entered automatically but WRONG (the costly failure)
  catch rate       share of must-review emails that were flagged

Usage
  python bench/run_bench.py --systems rule
  python bench/run_bench.py --systems rule,llm,hybrid --model hf.co/elyza/Llama-3-ELYZA-JP-8B-GGUF
  python bench/run_bench.py --systems rule,llm,hybrid --backend mock   # pipeline test only, NOT a result

Needs: Python 3.9+, Node.js, and for llm/hybrid a running Ollama (http://localhost:11434).
Standard library only; matplotlib is optional (for the chart).
"""
import argparse
import json
import re
import subprocess
import sys
import time
import unicodedata
import urllib.request
from datetime import date
from pathlib import Path

HERE = Path(__file__).parent
DATA = HERE / "data" / "emails.jsonl"
OUT = HERE / "results"

# ------------------------------------------------------------------ LLM prompt and output schema
# Design: the LLM only EXTRACTS what is written; tested code VALIDATES and converts.
# (First run: asking the model to convert dates itself made it return null for 令和 / English dates.)
REVIEW_REASONS = ["none", "missing_quantity", "unclear_date", "change_or_cancel", "other"]

SYSTEM_PROMPT = """あなたは受注メールから注文情報を書き出すアシスタントです。
- 本文に書かれている文字をそのまま書き出し、推測で補ったり変換したりしない。
- delivery_date_text には、納期として書かれている文字列をそのまま入れる（例:「令和9年3月20日」「4 Feb 2027」「来週の金曜日」）。書かれていなければ null。
- items には注文された商品だけを入れる。quantity は数字のみ（単位は不要）。数量が書かれていなければ null。
- review_reason は次のどれか1つ:
  none（通常の注文）/ missing_quantity（数量がない商品がある）/ unclear_date（納期が相対表現・年がない・月日の順が不明）/
  change_or_cancel（既存注文の変更・キャンセル依頼、返信の引用は新しい注文ではない）/ other（その他、人の確認が必要）
- 出力はJSONのみ。"""

FEW_SHOT_USER = "受信日: 2026-12-09\n件名: 注文\n\n本文:\n株式会社テスト商事の佐藤です。A4コピー用紙を20箱、令和9年1月15日までにお願いします。注文番号はPO-1111です。"
FEW_SHOT_ANSWER = json.dumps({"company": "株式会社テスト商事", "order_no": "PO-1111", "delivery_date_text": "令和9年1月15日",
                              "items": [{"product": "A4コピー用紙", "quantity": 20}], "review_reason": "none"}, ensure_ascii=False)

SCHEMA = {
    "type": "object",
    "properties": {
        "company": {"type": ["string", "null"]},
        "order_no": {"type": ["string", "null"]},
        "delivery_date_text": {"type": ["string", "null"]},
        "items": {"type": "array", "items": {"type": "object", "properties": {
            "product": {"type": "string"}, "quantity": {"type": ["integer", "null"]}},
            "required": ["product", "quantity"]}},
        "review_reason": {"type": "string", "enum": REVIEW_REASONS},
    },
    "required": ["company", "order_no", "delivery_date_text", "items", "review_reason"],
}


def load_emails():
    return [json.loads(line) for line in DATA.read_text(encoding="utf-8").splitlines() if line.strip()]


# ------------------------------------------------------------------ extractors
def run_rule(emails):
    """Runs src/Parser.js through bench/rule_extract.js (one Node process for all emails)."""
    payload = "\n".join(json.dumps({k: e[k] for k in ("id", "subject", "body", "received_at")}, ensure_ascii=False)
                        for e in emails)
    proc = subprocess.run(["node", str(HERE / "rule_extract.js")], input=payload.encode("utf-8"),
                          capture_output=True, check=True)
    out = {}
    for line in proc.stdout.decode("utf-8").splitlines():
        r = json.loads(line)
        out[r["id"]] = r
    return out


def ollama_chat(email, model, host):
    user = f"受信日: {email['received_at'][:10]}\n件名: {email['subject']}\n\n本文:\n{email['body']}"
    req = {
        "model": model, "stream": False, "format": SCHEMA,
        "options": {"temperature": 0},
        "messages": [{"role": "system", "content": SYSTEM_PROMPT},
                     {"role": "user", "content": FEW_SHOT_USER}, {"role": "assistant", "content": FEW_SHOT_ANSWER},
                     {"role": "user", "content": user}],
    }
    data = json.dumps(req).encode("utf-8")
    r = urllib.request.urlopen(urllib.request.Request(f"{host}/api/chat", data=data,
                                                       headers={"Content-Type": "application/json"}), timeout=600)
    return json.loads(json.loads(r.read())["message"]["content"])


def mock_llm(email, *_):
    """PIPELINE TEST ONLY: answers from the ground truth. Never report these numbers as results."""
    t = email["truth"]
    reason = "none" if not t["needs_review"] else {"missing_quantity": "missing_quantity", "change_request": "change_or_cancel",
                                                     "cancel_request": "change_or_cancel"}.get(t["reason"], "unclear_date")
    return {"company": t["company"], "order_no": t["order_no"], "delivery_date_text": t["delivery_date"],
            "items": t["items"], "review_reason": reason}


def to_int(q):
    """The model sometimes returns "500" or "500箱": keep the number if that is all there is."""
    if isinstance(q, bool):
        return None
    if isinstance(q, int):
        return q if q > 0 else None
    m = re.fullmatch(r"\s*([0-9,]+)\s*\D{0,6}\s*", unicodedata.normalize("NFKC", str(q or "")))
    if not m:
        return None
    n = int(m.group(1).replace(",", ""))
    return n if n > 0 else None


# Numbers that are part of a size or spec, not a quantity: "100サイズ", "205ml", "1L", "45L".
SPEC_SUFFIX = r"(?:サイズ|ml|l|cm|mm|kg|g|号|インチ|w|v|%)"
JA_UNITS = r"(?:個|点|箱|ケース|本|枚|袋|セット|台|冊|缶|パック|組|足|巻|ロール|束)"


def flat(text):
    """NFKC + lowercase + no spaces + no thousands commas, so 「段ボール 100サイズ」 == 「段ボール100サイズ」, 1,200 == 1200."""
    t = re.sub(r"\s+", "", unicodedata.normalize("NFKC", str(text or "")).lower())
    return re.sub(r"(?<=[0-9]),(?=[0-9]{3})", "", t)


NUMBER = re.compile(r"(?<![0-9])([0-9]+)(?![0-9])")


def first_quantity_after(text):
    """First number that is not a size/spec (skips 100サイズ, 205ml, 1L)."""
    for m in NUMBER.finditer(text):
        if not re.match(SPEC_SUFFIX, text[m.end():]):
            return int(m.group(1))
    return None


def quantity_matches(body_flat, product_flat, qty):
    """For each place the product is written: the first real number after it (Japanese / labeled style)
    or the number right before it (English: "send us 1200 Glass Jar 1L") must equal qty."""
    start = 0
    while True:
        i = body_flat.find(product_flat, start)
        if i < 0:
            return False
        after = body_flat[i + len(product_flat): i + len(product_flat) + 40]
        before = body_flat[max(0, i - 15): i]
        if first_quantity_after(after) == qty:
            return True
        m = re.search(r"(?<![0-9])([0-9]+)(?:pcs|units?|boxes?|x|×)?$", before)
        if m and int(m.group(1)) == qty:
            return True
        start = i + 1


def grounding_problems(body, items):
    """Checks that what the LLM returned is actually written in the email:
    - each product name appears in the email and is not cut off before a size ("段ボール" + "100サイズ")
    - its quantity is the number written next to it, not a number from a product name
    - the email does not mention more quantities (「10枚」) than the LLM returned items."""
    problems = []
    b = flat(body)
    for it in items:
        pf = flat(it["product"])
        if not pf or pf not in b:
            problems.append(f"product not found in email: {it['product']!r}")
            continue
        if all(re.match(r"[0-9]+" + SPEC_SUFFIX, b[k + len(pf):]) for k in [m.start() for m in re.finditer(re.escape(pf), b)]):
            problems.append(f"product name looks cut off: {it['product']!r}")
        if it["quantity"] is not None and not quantity_matches(b, pf, it["quantity"]):
            problems.append(f"quantity {it['quantity']} is not the number written next to {it['product']!r}")
    ja_qtys = re.findall(r"(?<![0-9])[0-9][0-9,]*" + JA_UNITS, unicodedata.normalize("NFKC", body))
    if len(ja_qtys) > len(items):
        problems.append(f"email mentions {len(ja_qtys)} quantities but only {len(items)} items were read")
    return problems


def validate_llm(raw, date_value, body=""):
    """Never trust the model's JSON blindly: check every field, flag anything off.
    date_value is the delivery date converted by the tested rule parser (None if unclear)."""
    problems = []
    items = []
    for it in raw.get("items") or []:
        name = str(it.get("product", "")).strip()
        if not name or name in ("needs_review", "review_reason", "items"):
            problems.append("malformed item")
            continue
        q = to_int(it.get("quantity"))
        if q is None:
            problems.append(f"no valid quantity for {name!r}")
        items.append({"product": name, "quantity": q})
    if not items:
        problems.append("no items")
    for k in ("company", "order_no"):
        if not raw.get(k):
            problems.append(f"missing {k}")
    if date_value is None:
        problems.append(f"delivery date not usable: {raw.get('delivery_date_text')!r}")
    if body and items:
        problems += grounding_problems(body, items)
    reason = raw.get("review_reason") if raw.get("review_reason") in REVIEW_REASONS else "other"
    reasons = ([reason] if reason != "none" else []) + problems
    return {"company": raw.get("company"), "order_no": raw.get("order_no"), "delivery_date": date_value,
            "delivery_date_text": raw.get("delivery_date_text"), "items": items,
            "needs_review": bool(reasons), "reasons": reasons}


def cleaned_body(e):
    """The text the products must be found in (the email body as received)."""
    return e["body"]


def parse_dates(rows):
    """rows: [{id, text, received_at}] -> {id: 'YYYY-MM-DD' or None}, using src/Parser.js via date_parse.js."""
    if not rows:
        return {}
    payload = "\n".join(json.dumps(r, ensure_ascii=False) for r in rows)
    proc = subprocess.run(["node", str(HERE / "date_parse.js")], input=payload.encode("utf-8"),
                          capture_output=True, check=True)
    out = {}
    for line in proc.stdout.decode("utf-8").splitlines():
        r = json.loads(line)
        out[r["id"]] = None if r["asap"] else r["value"]
    return out


def load_saved_raw():
    """Raw LLM answers from the last run (bench/results/predictions_llm.jsonl): re-score without re-running the model."""
    path = OUT / "predictions_llm.jsonl"
    saved = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        r = json.loads(line)
        saved[r["id"]] = (r.get("raw") or {"error": "no raw answer saved"}, r.get("seconds"))
    return saved


def run_llm(emails, model, host, backend, saved=None):
    call = mock_llm if backend == "mock" else ollama_chat
    raw, secs, total = {}, {}, 0.0
    if saved is not None:
        for e in emails:
            raw[e["id"]], secs[e["id"]] = saved.get(e["id"], ({"error": "not in saved run"}, None))
        emails_to_call = []
    else:
        emails_to_call = emails
    for n, e in enumerate(emails_to_call, 1):
        t0 = time.time()
        try:
            raw[e["id"]] = call(e, model, host)
        except Exception as ex:  # model or JSON failure -> a human checks it
            raw[e["id"]] = {"error": str(ex)}
        secs[e["id"]] = round(time.time() - t0, 2)
        total += secs[e["id"]]
        left = (len(emails_to_call) - n) * total / n / 60
        print(f"\r  llm {n}/{len(emails_to_call)}  avg {total / n:.1f}s/email  ~{left:.0f} min left   ", end="", file=sys.stderr)
    if emails_to_call:
        print(file=sys.stderr)
    dates = parse_dates([{"id": e["id"], "text": raw[e["id"]].get("delivery_date_text") or "",
                          "received_at": e["received_at"]} for e in emails])
    out = {}
    for e in emails:
        r = raw[e["id"]]
        if "error" in r:
            v = {"company": None, "order_no": None, "delivery_date": None, "items": [],
                 "needs_review": True, "reasons": [f"llm error: {r['error']}"]}
        else:
            v = validate_llm(r, dates.get(e["id"]), cleaned_body(e))
        v.update(id=e["id"], seconds=secs[e["id"]], raw=r)
        out[e["id"]] = v
    return out


KEEP_WITH_HUMAN = re.compile(r"^(返信メール|変更・キャンセル|添付ファイル|同じ注文番号)")


def run_hybrid(emails, rule_out, llm_fn):
    """Rules first. Hand to the LLM only what the rules could not read; keep risky emails with a human."""
    out, to_llm = {}, []
    for e in emails:
        r = rule_out[e["id"]]
        if not r["needs_review"] or any(KEEP_WITH_HUMAN.match(x) for x in r["reasons"]):
            out[e["id"]] = dict(r, route="rule")
        else:
            to_llm.append(e)
    for i, r in llm_fn(to_llm).items():
        out[i] = dict(r, route="llm")
    return out


# ------------------------------------------------------------------ scoring
def norm(s):
    s = unicodedata.normalize("NFKC", str(s or "")).lower()
    return re.sub(r"\s+", "", s)


def item_set(items):
    return sorted((norm(i["product"]), i.get("quantity")) for i in items or [])


def field_hits(pred, truth):
    return {
        "company": norm(pred.get("company")) == norm(truth["company"]),
        "order_no": norm(pred.get("order_no")) == norm(truth["order_no"]),
        "delivery_date": pred.get("delivery_date") == truth["delivery_date"],
        "items": item_set(pred.get("items")) == item_set(truth["items"]),
    }


def score(emails, preds):
    clean = [e for e in emails if not e["truth"]["needs_review"]]
    must = [e for e in emails if e["truth"]["needs_review"]]
    auto_ok = auto_wrong = flagged_clean = caught = 0
    fields = {"company": 0, "order_no": 0, "delivery_date": 0, "items": 0}
    silent = []
    by_style = {}
    for e in clean:
        p = preds[e["id"]]
        hits = field_hits(p, e["truth"])
        for k, v in hits.items():
            fields[k] += v
        s = by_style.setdefault(e["style"], [0, 0])
        s[1] += 1
        if p["needs_review"]:
            flagged_clean += 1
        elif all(hits.values()):
            auto_ok += 1
            s[0] += 1
        else:
            auto_wrong += 1
            silent.append({"id": e["id"], "wrong": [k for k, v in hits.items() if not v]})
    for e in must:
        p = preds[e["id"]]
        if p["needs_review"]:
            caught += 1
        else:
            silent.append({"id": e["id"], "wrong": ["should have been flagged: " + e["truth"]["reason"]]})
    secs = [p.get("seconds") for p in preds.values() if p.get("seconds") is not None]
    return {
        "clean_emails": len(clean), "must_review_emails": len(must),
        "automation_rate": auto_ok / len(clean) if clean else None,
        "auto_correct": auto_ok, "flagged_clean": flagged_clean,
        "silent_errors": auto_wrong + (len(must) - caught),
        "catch_rate": caught / len(must) if must else None,
        "field_accuracy": {k: (v / len(clean) if clean else None) for k, v in fields.items()},
        "auto_by_style": {k: f"{a}/{n}" for k, (a, n) in sorted(by_style.items())},
        "avg_seconds_per_llm_call": round(sum(secs) / len(secs), 2) if secs else None,
        "llm_calls": len(secs),
        "silent_error_cases": silent,
    }


# ------------------------------------------------------------------ report
def pct(x):
    return "-" if x is None else f"{x:.0%}"


def write_report(results, model, backend):
    OUT.mkdir(exist_ok=True)
    (OUT / "scores.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    systems = list(results)
    lines = [f"# Order-email extraction benchmark\n",
             f"Dataset: {next(iter(results.values()))['clean_emails']} clean emails + "
             f"{next(iter(results.values()))['must_review_emails']} that must be flagged. "
             f"LLM: `{model}`{' (MOCK - pipeline test, not a real result)' if backend == 'mock' else ''}.\n",
             "| System | Automation rate | Silent errors | Catch rate | LLM calls | Avg s/LLM call |",
             "| --- | --- | --- | --- | --- | --- |"]
    for s in systems:
        r = results[s]
        lines.append(f"| {s} | {pct(r['automation_rate'])} | {r['silent_errors']} | {pct(r['catch_rate'])} | "
                     f"{r['llm_calls']} | {r['avg_seconds_per_llm_call'] or '-'} |")
    lines += ["", "## Automated correctly, by email style", "",
              "| Style | " + " | ".join(systems) + " |", "| --- |" + " --- |" * len(systems)]
    for style in next(iter(results.values()))["auto_by_style"]:
        lines.append(f"| {style} | " + " | ".join(results[s]["auto_by_style"][style] for s in systems) + " |")
    lines += ["", "## Field accuracy on clean emails (flagged or not)", "",
              "| Field | " + " | ".join(systems) + " |", "| --- |" + " --- |" * len(systems)]
    for f in ("company", "order_no", "delivery_date", "items"):
        lines.append(f"| {f} | " + " | ".join(pct(results[s]['field_accuracy'][f]) for s in systems) + " |")
    (OUT / "results.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        fig, (a1, a2) = plt.subplots(1, 2, figsize=(9, 3.6))
        a1.bar(systems, [(results[s]["automation_rate"] or 0) * 100 for s in systems], color="#3b6ea8")
        a1.set_title("Clean emails automated correctly (%)")
        a1.set_ylim(0, 100)
        a2.bar(systems, [results[s]["silent_errors"] for s in systems], color="#c0504d")
        a2.set_title("Silent errors (lower is better)")
        for ax in (a1, a2):
            ax.spines[["top", "right"]].set_visible(False)
        fig.tight_layout()
        fig.savefig(OUT / "chart.png", dpi=150)
    except ImportError:
        pass
    print((OUT / "results.md").read_text(encoding="utf-8"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--systems", default="rule,llm,hybrid")
    ap.add_argument("--model", default="hf.co/elyza/Llama-3-ELYZA-JP-8B-GGUF")
    ap.add_argument("--host", default="http://localhost:11434")
    ap.add_argument("--backend", choices=["ollama", "mock"], default="ollama")
    ap.add_argument("--limit", type=int, default=0, help="use only N emails, spread across all styles (quick check)")
    ap.add_argument("--from-saved", action="store_true",
                    help="re-score the raw LLM answers saved by the last run instead of calling the model again")
    args = ap.parse_args()

    emails = load_emails()
    if args.limit:
        # Spread the sample across the whole file so every email style (and some must-review emails) is included.
        step = max(1, len(emails) // args.limit)
        emails = emails[::step][:args.limit]
    systems = [s.strip() for s in args.systems.split(",")]
    saved = load_saved_raw() if args.from_saved else None
    llm_fn = lambda es: run_llm(es, args.model, args.host, args.backend, saved)

    preds, results = {}, {}
    rule_out = run_rule(emails) if ("rule" in systems or "hybrid" in systems) else None
    if "rule" in systems:
        preds["rule"] = rule_out
    if "llm" in systems:
        preds["llm"] = llm_fn(emails)
    if "hybrid" in systems:
        # If the LLM already read every email, reuse its answers instead of asking it twice.
        hybrid_llm = (lambda es: {e["id"]: preds["llm"][e["id"]] for e in es}) if "llm" in preds else llm_fn
        preds["hybrid"] = run_hybrid(emails, rule_out, hybrid_llm)

    OUT.mkdir(exist_ok=True)
    for s, p in preds.items():
        with (OUT / f"predictions_{s}.jsonl").open("w", encoding="utf-8") as f:
            for e in emails:
                f.write(json.dumps(dict(p[e["id"]], truth=e["truth"]), ensure_ascii=False) + "\n")
        results[s] = score(emails, p)
    write_report(results, args.model, args.backend)


if __name__ == "__main__":
    main()
