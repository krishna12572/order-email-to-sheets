"""
generate_dataset.py - builds a labeled evaluation set of fictional order emails.

Every email comes with its ground truth:
  - company, order_no, delivery_date (YYYY-MM-DD), items [{product, quantity}]
  - needs_review: True when a careful human would NOT enter it without checking
    (missing quantity, ambiguous or relative date, change/cancel request, ...)

Emails are written in several styles on purpose:
  labeled   "会社名：..." lines (what the rule-based parser was built for)
  list      labeled header + "・商品 × 10箱" item lines
  english   "Company: ..." lines, repeated Product/Quantity
  fullwidth 【】 labels and full-width digits
  prose     free-form sentences with no labels (hard for rules, the LLM's chance)
  tricky    cases that MUST be flagged for review

Usage:  python bench/generate_dataset.py            -> bench/data/emails.jsonl
All names and numbers are made up. Fixed random seed, so the set is reproducible.
"""
import json
import random
from datetime import date, timedelta
from pathlib import Path

SEED = 42
RECEIVED = "2026-12-09T10:00:00+09:00"  # every email is "received" on this day

COMPANIES_JA = ["株式会社サンプル商事", "有限会社テスト物産", "株式会社みどり食品", "株式会社あおぞら製作所",
                "合同会社ひかり事務機", "株式会社さくら物流", "株式会社やまと資材"]
COMPANIES_EN = ["Example Trading Ltd.", "Blue Harbor Foods Inc.", "Northwind Supplies", "Maple Office Co."]
PRODUCTS_JA = [("業務用ペーパータオル", "箱"), ("ゴミ袋 45L", "袋"), ("紙コップ 205ml", "個"), ("ハンドソープ 詰替用", "本"),
               ("コピー用紙 A4", "箱"), ("養生テープ", "巻"), ("使い捨て手袋 M", "箱"), ("段ボール 100サイズ", "枚")]
PRODUCTS_EN = [("Stainless Bottle 500ml", "pcs"), ("Glass Jar 1L", "pcs"), ("Paper Bag M", "pcs"),
               ("Kraft Box S", "pcs"), ("Cotton Tote", "pcs")]

FULLWIDTH = str.maketrans("0123456789-/:", "０１２３４５６７８９－／：")
WEEKDAY_JA = "月火水木金土日"
MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def rand_date(rng):
    d = date(2027, 1, 5) + timedelta(days=rng.randint(0, 80))
    return d


def po(rng):
    return f"PO-{rng.randint(1000, 9999)}"


def items(rng, pool, n):
    picks = rng.sample(pool, n)
    return [{"product": p, "quantity": rng.choice([3, 5, 10, 12, 20, 24, 50, 100, 120, 500, 1200]), "unit": u}
            for p, u in picks]


def truth(company, order_no, d, its, needs_review=False, reason=""):
    return {
        "company": company, "order_no": order_no,
        "delivery_date": d.isoformat() if d else None,
        "items": [{"product": i["product"], "quantity": i["quantity"]} for i in its],
        "needs_review": needs_review, "reason": reason,
    }


# ---------------------------------------------------------------- styles
def labeled(rng):
    c, o, d, its = rng.choice(COMPANIES_JA), po(rng), rand_date(rng), items(rng, PRODUCTS_JA, 1)
    i = its[0]
    body = (f"いつもお世話になっております。\n下記の通り注文いたします。\n\n"
            f"会社名：{c}\n注文番号：{o}\n商品名：{i['product']}\n数量：{i['quantity']}{i['unit']}\n"
            f"納期：{d:%Y/%m/%d}\n\nよろしくお願いいたします。")
    return "labeled", f"ご注文（{o}）", body, truth(c, o, d, its)


def listed(rng):
    c, o, d, its = rng.choice(COMPANIES_JA), po(rng), rand_date(rng), items(rng, PRODUCTS_JA, rng.randint(2, 4))
    lines = "\n".join(f"・{i['product']} × {i['quantity']}{i['unit']}" for i in its)
    when = rng.choice([f"{d:%Y/%m/%d}", f"{d.month}/{d.day}({WEEKDAY_JA[d.weekday()]})必着", f"{d.year}年{d.month}月{d.day}日"])
    body = (f"お世話になっております。\n以下の通り発注いたします。\n\n会社名：{c}\n注文番号：{o}\n納期：{when}\n\n{lines}\n\n"
            f"--\n{c} 購買部\nTEL：03-{rng.randint(1000, 9999)}-{rng.randint(1000, 9999)}\n〒100-0001 東京都千代田区1-1-1")
    return "list", f"発注のご連絡 {o}", body, truth(c, o, d, its)


def english(rng):
    c, o, d, its = rng.choice(COMPANIES_EN), po(rng), rand_date(rng), items(rng, PRODUCTS_EN, rng.randint(1, 3))
    blocks = "\n".join(f"Product: {i['product']}\nQuantity: {i['quantity']} {i['unit']}" for i in its)
    when = rng.choice([f"{MONTHS_EN[d.month - 1]} {d.day}, {d.year}", f"{d.day} {MONTHS_EN[d.month - 1]} {d.year}", f"{d:%Y-%m-%d}"])
    body = f"Hello,\n\nPlease process the following order.\n\nCompany: {c}\nOrder No: {o}\nDelivery Date: {when}\n\n{blocks}\n\nBest regards,\nAlex"
    return "english", f"Order {o}", body, truth(c, o, d, its)


def fullwidth(rng):
    c, o, d, its = rng.choice(COMPANIES_JA), po(rng), rand_date(rng), items(rng, PRODUCTS_JA, 1)
    i = its[0]
    body = (f"【会社名】：{c}\n【注文番号】：{o.translate(FULLWIDTH)}\n【商品名】：{i['product']}\n"
            f"【数量】：{str(i['quantity']).translate(FULLWIDTH)}{i['unit']}\n【納期】：{f'{d.year}年{d.month}月{d.day}日'.translate(FULLWIDTH)}")
    return "fullwidth", "注文書送付", body, truth(c, o, d, its)


def reiwa(rng):
    c, o, d, its = rng.choice(COMPANIES_JA), po(rng), rand_date(rng), items(rng, PRODUCTS_JA, 1)
    i = its[0]
    when = rng.choice([f"令和{d.year - 2018}年{d.month}月{d.day}日", f"R{d.year - 2018}.{d.month}.{d.day}"])
    body = f"会社名：{c}\n注文番号：{o}\n商品名：{i['product']}\n数量：{i['quantity']}{i['unit']}\n納期：{when}"
    return "reiwa", f"注文 {o}", body, truth(c, o, d, its)


def prose_ja(rng):
    c, o, d, its = rng.choice(COMPANIES_JA), po(rng), rand_date(rng), items(rng, PRODUCTS_JA, rng.randint(1, 2))
    parts = "、".join(f"{i['product']}を{i['quantity']}{i['unit']}" for i in its)
    body = (f"いつもお世話になっております。{c}の山田です。\n"
            f"{parts}、{d.year}年{d.month}月{d.day}日までに納品をお願いできますでしょうか。\n"
            f"社内の注文番号は{o}です。\nお手数ですがよろしくお願いいたします。")
    return "prose", "追加の注文をお願いします", body, truth(c, o, d, its)


def prose_en(rng):
    c, o, d, its = rng.choice(COMPANIES_EN), po(rng), rand_date(rng), items(rng, PRODUCTS_EN, rng.randint(1, 2))
    parts = " and ".join(f"{i['quantity']} {i['product']}" for i in its)
    body = (f"Hi team,\n\nThis is Sam from {c}{'' if c.endswith('.') else '.'} Could you send us {parts}? "
            f"We need them delivered by {MONTHS_EN[d.month - 1]} {d.day}, {d.year}. Our PO number is {o}.\n\nThanks!")
    return "prose", "New order", body, truth(c, o, d, its)


# ---------------------------------------------------------------- must be flagged
def missing_qty(rng):
    c, o, d, its = rng.choice(COMPANIES_JA), po(rng), rand_date(rng), items(rng, PRODUCTS_JA, 1)
    body = f"会社名：{c}\n注文番号：{o}\n商品名：{its[0]['product']}\n納期：{d:%Y/%m/%d}\n\n数量は後ほどご連絡します。"
    return "tricky", f"注文 {o}", body, truth(c, o, d, its, True, "missing_quantity")


def ambiguous_date(rng):
    c, o, its = rng.choice(COMPANIES_EN), po(rng), items(rng, PRODUCTS_EN, 1)
    m, dd = rng.randint(1, 12), rng.randint(1, 12)
    while m == dd:
        dd = rng.randint(1, 12)
    i = its[0]
    body = f"Company: {c}\nOrder No: {o}\nProduct: {i['product']}\nQuantity: {i['quantity']}\nDelivery Date: {m:02d}/{dd:02d}/2027"
    return "tricky", f"Order {o}", body, truth(c, o, None, its, True, "ambiguous_date")


def relative_date(rng):
    c, o, its = rng.choice(COMPANIES_JA), po(rng), items(rng, PRODUCTS_JA, 1)
    i = its[0]
    when = rng.choice(["来週の金曜日", "なるべく早めに", "最短でお願いします", "月末まで"])
    body = f"会社名：{c}\n注文番号：{o}\n商品名：{i['product']}\n数量：{i['quantity']}{i['unit']}\n納期：{when}"
    return "tricky", f"注文 {o}", body, truth(c, o, None, its, True, "no_exact_date")


def change_reply(rng):
    c, o, d, its = rng.choice(COMPANIES_JA), po(rng), rand_date(rng), items(rng, PRODUCTS_JA, 1)
    i = its[0]
    new_q = i["quantity"] + rng.choice([5, 10, 20])
    body = (f"お世話になっております。\n先ほどの{o}ですが、数量を{i['quantity']}{i['unit']}から{new_q}{i['unit']}に変更をお願いいたします。\n\n"
            f"2026年12月8日(火) 15:02 {c} <order@example.co.jp>:\n> 会社名：{c}\n> 注文番号：{o}\n"
            f"> 商品名：{i['product']}\n> 数量：{i['quantity']}{i['unit']}\n> 納期：{d:%Y/%m/%d}")
    t = truth(c, o, d, [{"product": i["product"], "quantity": new_q, "unit": i["unit"]}], True, "change_request")
    return "tricky", f"Re: ご注文（{o}）", body, t


def cancel(rng):
    c, o, d, its = rng.choice(COMPANIES_EN), po(rng), rand_date(rng), items(rng, PRODUCTS_EN, 1)
    body = f"Hi,\n\nPlease cancel the order {o} we sent yesterday ({its[0]['quantity']} {its[0]['product']}). Sorry for the trouble.\n\nSam, {c}"
    return "tricky", f"Cancel {o}", body, truth(c, o, None, [], True, "cancel_request")


GENERATORS = [(labeled, 14), (listed, 14), (english, 12), (fullwidth, 8), (reiwa, 8), (prose_ja, 12), (prose_en, 8),
              (missing_qty, 6), (ambiguous_date, 6), (relative_date, 6), (change_reply, 6), (cancel, 4)]


def main():
    rng = random.Random(SEED)
    out = Path(__file__).parent / "data" / "emails.jsonl"
    out.parent.mkdir(parents=True, exist_ok=True)
    rows = []
    for gen, n in GENERATORS:
        for _ in range(n):
            style, subject, body, t = gen(rng)
            rows.append({"id": f"e{len(rows) + 1:03d}", "style": style, "subject": subject,
                         "received_at": RECEIVED, "body": body, "truth": t})
    with out.open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    flagged = sum(r["truth"]["needs_review"] for r in rows)
    print(f"Wrote {len(rows)} emails to {out} ({flagged} should be flagged for review)")


if __name__ == "__main__":
    main()
