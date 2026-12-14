# Order-email extraction benchmark

Dataset: 76 clean emails + 28 that must be flagged. LLM: `hf.co/elyza/Llama-3-ELYZA-JP-8B-GGUF`.

| System | Automation rate | Silent errors | Catch rate | LLM calls | Avg s/LLM call |
| --- | --- | --- | --- | --- | --- |
| rule | 74% | 0 | 100% | 0 | - |

## Automated correctly, by email style

| Style | rule |
| --- | --- |
| english | 12/12 |
| fullwidth | 8/8 |
| labeled | 14/14 |
| list | 14/14 |
| prose | 0/20 |
| reiwa | 8/8 |

## Field accuracy on clean emails (flagged or not)

| Field | rule |
| --- | --- |
| company | 74% |
| order_no | 74% |
| delivery_date | 74% |
| items | 74% |
