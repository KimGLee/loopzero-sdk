---
"loopzero-sdk": patch
---

`searchSkills`, `skill_search` and `tool_search` match words written in any script. A query such as `发票`, `счёт` or `बिल` found nothing before, because only ASCII letters and digits counted as words, and a Chinese or Japanese word now also matches inside an unspaced description ([#135](https://github.com/getloopscale/loopzero-sdk/issues/135)).
