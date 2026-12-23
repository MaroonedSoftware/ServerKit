---
'@maroonedsoftware/servercore': patch
---

Skip the remaining `shutdown` hooks once `shutdownBudgetMs` runs out. A timer firing just ahead of the clock could start one more hook after the budget was spent.
