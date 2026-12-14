# Order-email extraction benchmark

Dataset: 76 clean emails + 28 that must be flagged. LLM: `hf.co/elyza/Llama-3-ELYZA-JP-8B-GGUF`.

| System | Automation rate | Silent errors | Catch rate | LLM calls | Avg s/LLM call |
| --- | --- | --- | --- | --- | --- |
| rule | 74% | 0 | 100% | 0 | - |
| llm | 89% | 0 | 100% | 104 | 34.71 |
| hybrid | 93% | 0 | 100% | 38 | 33.27 |

## Automated correctly, by email style

| Style | rule | llm | hybrid |
| --- | --- | --- | --- |
| english | 12/12 | 11/12 | 12/12 |
| fullwidth | 8/8 | 8/8 | 8/8 |
| labeled | 14/14 | 14/14 | 14/14 |
| list | 14/14 | 12/14 | 14/14 |
| prose | 0/20 | 15/20 | 15/20 |
| reiwa | 8/8 | 8/8 | 8/8 |

## Field accuracy on clean emails (flagged or not)

| Field | rule | llm | hybrid |
| --- | --- | --- | --- |
| company | 74% | 100% | 100% |
| order_no | 74% | 100% | 100% |
| delivery_date | 74% | 100% | 100% |
| items | 74% | 89% | 93% |
