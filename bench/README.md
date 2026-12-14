# Benchmark: rules vs. a Japanese LLM vs. a hybrid

Reading an order email has one costly failure mode: an order that is entered automatically **but wrong**
(a silent error). This benchmark measures, on a labeled set of 104 fictional emails, how much work each
approach automates and how many silent errors it makes.

| System | How it works |
| --- | --- |
| `rule` | The project's rule-based parser (`src/Parser.js`). Fast, private, never guesses. |
| `llm` | A local LLM through Ollama, by default ELYZA's [Llama-3-ELYZA-JP-8B](https://huggingface.co/elyza/Llama-3-ELYZA-JP-8B-GGUF), returning JSON that is validated before use. |
| `hybrid` | Rules first; only emails the rules could not read go to the LLM. Replies, change/cancel requests and attachments always stay with a human. |

## Metrics

- **Automation rate**: share of clean emails entered correctly with no human check.
- **Silent errors**: emails entered automatically but wrong, plus must-review emails that were not flagged. Lower is better; the target is 0.
- **Catch rate**: share of must-review emails (missing quantity, ambiguous or relative date, change or cancel request) that were flagged.

## Dataset

`python bench/generate_dataset.py` writes `bench/data/emails.jsonl`: 104 emails with ground truth, fixed seed.

| Style | Emails | Example |
| --- | --- | --- |
| labeled | 14 | 会社名：… / 注文番号：… / 数量：12箱 |
| list | 14 | ・養生テープ × 50巻, weekday and 必着 dates, signature with TEL |
| english | 12 | Company: … / repeated Product and Quantity |
| fullwidth | 8 | 【数量】：２０巻 |
| reiwa | 8 | 令和9年1月29日, R9.1.29 |
| prose | 20 | 「紙コップ 205mlを500個、2027年3月1日までに…」 (no labels) |
| must review | 28 | missing quantity, 07/03/2027, 来週の金曜日, change request in a reply, cancel |

## Results so far (rules only)

| System | Automation rate | Silent errors | Catch rate |
| --- | --- | --- | --- |
| rule (before fix) | 58% | 8 | 100% |
| rule (after fix) | 74% | 0 | 100% |

The first run found a real bug: an item with a unit the parser did not know (「養生テープ × 50巻」) was
**dropped without a warning**, so 8 multi-item orders would have been entered with a product missing.
The fix accepts any unit after 「×」 and flags any bullet line it cannot read; two regression tests were added.

The rules still automate 0 of 20 free-form (prose) emails. That is the gap the LLM is meant to close.

## Run the LLM on your own computer

1. Install Ollama: `winget install Ollama.Ollama` (or download it from ollama.com), then open a new terminal.
2. Download ELYZA's model (about 5 GB; 16 GB of RAM recommended, no GPU required):
   `ollama pull hf.co/elyza/Llama-3-ELYZA-JP-8B-GGUF`
3. Quick check on 10 emails: `python bench/run_bench.py --systems rule,llm,hybrid --limit 10`
4. Full run: `python bench/run_bench.py --systems rule,llm,hybrid`

Results go to `bench/results/` (`results.md`, `scores.json`, `chart.png`, and one predictions file per system,
so every error can be inspected). If the 8B model is too slow on your machine, try a smaller one, for example
`--model qwen2.5:3b` after `ollama pull qwen2.5:3b`, and report both.

`--backend mock` answers from the ground truth. It only tests that the pipeline runs; never report its numbers.
