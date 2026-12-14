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
SYSTEM_PROMPT = """あなたは受注メールから注文情報を取り出すアシスタントです。
次のルールを必ず守ってください。
- 本文に書かれている情報だけを使い、推測で補わない。
- 納期は YYYY-MM-DD 形式。年が書かれていない日付、「来週」「月末」「最短」などの相対表現、
  01/02/2027 のように月と日の順番が判断できない日付は null にし、needs_review を true にする。
- 数量が書かれていない商品は quantity を null にし、needs_review を true にする。
- 注文の変更・キャンセルの依頼、返信で引用された過去の注文は新しい注文として扱わず、needs_review を true にする。
- 少しでも自信がない場合は needs_review を true にし、reason に理由を短く書く。
- 出力は指定された JSON のみ。"""

SCHEMA = {
    "type": "object",
    "properties": {
        "company": {"type": ["string", "null"]},
        "order_no": {"type": ["string", "null"]},
        "delivery_date": {"type": ["string", "null"]},
        "items": {"type": "array", "items": {"type": "object", "properties": {
            "product": {"type": "string"}, "quantity": {"type": ["integer", "null"]}},
            "required": ["product", "quantity"]}},
        "needs_review": {"type": "boolean"},
        "reason": {"type": "string"},
    },
    "required": ["company", "order_no", "delivery_date", "items", "needs_review", "reason"],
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
        "messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": user}],
    }
    data = json.dumps(req).encode("utf-8")
    r = urllib.request.urlopen(urllib.request.Request(f"{host}/api/chat", data=data,
                                                       headers={"Content-Type": "application/json"}), timeout=600)
    return json.loads(json.loads(r.read())["message"]["content"])


def mock_llm(email, *_):
    """PIPELINE TEST ONLY: answers from the ground truth. Never report these numbers as results."""
    t = email["truth"]
    return {"company": t["company"], "order_no": t["order_no"], "delivery_date": t["delivery_date"],
            "items": t["items"], "needs_review": t["needs_review"], "reason": t["reason"]}


def validate_llm(raw):
    """Never trust the model's JSON blindly: check types and values, flag anything off."""
    problems = []
    d = raw.get("delivery_date")
    if d is not None:
        try:
            date.fromisoformat(d)
        except (TypeError, ValueError):
            problems.append(f"invalid date {d!r}")
            d = None
    items = []
    for it in raw.get("items") or []:
        q = it.get("quantity")
        if not isinstance(q, int) or q <= 0:
            problems.append(f"bad quantity for {it.get('product')!r}")
            q = None
        items.append({"product": str(it.get("product", "")).strip(), "quantity": q})
    if not items:
        problems.append("no items")
    for k in ("company", "order_no"):
        if not raw.get(k):
            problems.append(f"missing {k}")
    if d is None:
        problems.append("no delivery date")
    needs_review = bool(raw.get("needs_review")) or bool(problems)
    reasons = ([raw.get("reason")] if raw.get("reason") else []) + problems
    return {"company": raw.get("company"), "order_no": raw.get("order_no"), "delivery_date": d,
            "items": items, "needs_review": needs_review, "reasons": reasons}


def run_llm(emails, model, host, backend):
    call = mock_llm if backend == "mock" else ollama_chat
    out, total = {}, 0.0
    for n, e in enumerate(emails, 1):
        t0 = time.time()
        try:
            r = validate_llm(call(e, model, host))
        except Exception as ex:  # model or JSON failure -> a human checks it
            r = {"company": None, "order_no": None, "delivery_date": None, "items": [],
                 "needs_review": True, "reasons": [f"llm error: {ex}"]}
        r["seconds"] = round(time.time() - t0, 2)
        total += r["seconds"]
        r["id"] = e["id"]
        out[e["id"]] = r
        left = (len(emails) - n) * total / n / 60
        print(f"\r  llm {n}/{len(emails)}  avg {total / n:.1f}s/email  ~{left:.0f} min left   ", end="", file=sys.stderr)
    print(file=sys.stderr)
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
    ap.add_argument("--limit", type=int, default=0, help="use only the first N emails (quick check)")
    args = ap.parse_args()

    emails = load_emails()
    if args.limit:
        # Spread the sample across the whole file so every email style (and some must-review emails) is included.
        step = max(1, len(emails) // args.limit)
        emails = emails[::step][:args.limit]
    systems = [s.strip() for s in args.systems.split(",")]
    llm_fn = lambda es: run_llm(es, args.model, args.host, args.backend)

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
