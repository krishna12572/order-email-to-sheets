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

## Results

All 104 emails. LLM: ELYZA's Llama-3-ELYZA-JP-8B (GGUF, Q4_K_M) through Ollama, run on a laptop CPU
(Intel Core i5-8350U, 16 GB RAM, no GPU), about 35 seconds per email.

| System | Clean emails automated correctly | Silent errors | Must-review emails caught | LLM calls |
| --- | --- | --- | --- | --- |
| rule | 74% | 0 | 100% | 0 |
| llm | 89% | 0 | 100% | 104 |
| **hybrid** | **93%** | **0** | **100%** | **38** |

The hybrid automates the most while calling the LLM on only 38 of 104 emails: the rules read the structured
emails instantly, and the LLM reads the free-form ones (15 of 20 prose emails, which the rules cannot read at all).

## How the result was reached

Each step was driven by a failure the benchmark exposed, not by guessing.

| Step | Change | Result |
| --- | --- | --- |
| 1 | Rules only, first run | 58% automated, **8 silent errors**: items with an unknown unit (「養生テープ × 50巻」) were dropped |
| 2 | Accept any unit after 「×」, flag unreadable item lines | 74% automated, 0 silent errors |
| 3 | LLM asked to extract **and** convert dates to YYYY-MM-DD (10-email sample) | 38% automated: it returned null for 令和 and English dates and flagged simple emails |
| 4 | **LLM extracts, code validates**: the LLM copies the date as written, the tested rule parser converts it; review reason from a fixed list; one worked example in the prompt | 89% (LLM) / 93% (hybrid), but **1 silent error** |
| 5 | **Grounding check**: every product and quantity the LLM returns must be written in the email (a quantity next to its product, not a number from a name such as 「100サイズ」; no name cut off before a size; no more quantities in the email than items read) | 93% automated, **0 silent errors**, no correct answer flagged |

The remaining silent error in step 4 was e059: the LLM shortened 「段ボール 100サイズ」 to 「段ボール」, which would
have entered the wrong product. The grounding check flags it as a cut-off name. `--from-saved` re-scores the saved
LLM answers, so step 5 was evaluated without re-running the model.

Limits: the emails are synthetic (written from templates), 104 is a small set, and every number here comes from this set
only. Real client emails will be messier; the point of the benchmark is that each new failure can be measured the same way.

## Run the LLM on your own computer

1. Install Ollama: `winget install Ollama.Ollama` (or download it from ollama.com), then open a new terminal.
2. Download ELYZA's model (about 5 GB; 16 GB of RAM recommended, no GPU required):
   `ollama pull hf.co/elyza/Llama-3-ELYZA-JP-8B-GGUF`
3. Quick check on 10 emails: `python bench/run_bench.py --systems rule,llm,hybrid --limit 10`
4. Full run: `python bench/run_bench.py --systems rule,llm,hybrid`
5. Re-score the saved answers after changing validation (no model calls): `python bench/run_bench.py --systems rule,llm,hybrid --from-saved`

Results go to `bench/results/` (`results.md`, `scores.json`, `chart.png`, and one predictions file per system,
so every error can be inspected). If the 8B model is too slow on your machine, try a smaller one, for example
`--model qwen2.5:3b` after `ollama pull qwen2.5:3b`, and report both.

`--backend mock` answers from the ground truth. It only tests that the pipeline runs; never report its numbers.
