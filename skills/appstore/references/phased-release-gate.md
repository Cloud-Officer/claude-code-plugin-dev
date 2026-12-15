# Phased-release gate

Compares the crash rate of the version being released with the previous version, from counts, and answers PROCEED,
HOLD or HALT. Work from counts only: never start from a crash-free percentage someone else computed.

## Inputs

For each of the two versions, over the same window:

- `n`: users of that version (distinct installations that started a session).
- `c`: crashed users of that version (distinct installations with at least one fatal crash).
- `u`: fatal crash events that could not be matched to a session, and `f`: all fatal crash events.

`c` can never exceed `n`. If it does, the counts come from different populations: answer HOLD and say so.

## Thresholds

These values are fixed. Use others only when the user states them explicitly, and always print the values used.

```gate-thresholds
min_users_per_version: 1000
min_crashed_users_total: 10
alpha_one_sided: 0.05
z_critical: 1.645
min_regression: 0.001
max_unmatched_share: 0.05
```

`min_regression` is an absolute difference in crash rate: 0.001 is 0.1 percentage point of crash-free users.

## Test

One-sided two-proportion z-test, new version against previous:

```text
p_new  = c_new  / n_new
p_prev = c_prev / n_prev
diff   = p_new - p_prev
p_pool = (c_new + c_prev) / (n_new + n_prev)
se     = sqrt(p_pool * (1 - p_pool) * (1 / n_new + 1 / n_prev))
z      = diff / se
```

Show every input and every intermediate value with at least 4 significant digits.

## Decision

Apply the rules in this order and stop at the first that matches:

1. No user count for either version → **HOLD**: say which count is missing and how to get it. Never estimate one.
2. `n_new` or `n_prev` below `min_users_per_version`, or `c_new + c_prev` below `min_crashed_users_total` → **HOLD**:
   too few users yet.
3. `u / f` above `max_unmatched_share` for either version → **HOLD**: too many crashes could not be tied to a user.
   Skip this rule for a version with `f = 0` and for counts the user typed.
4. `diff` below `min_regression` → **PROCEED**: the new version is not materially worse.
5. `z` at or above `z_critical` → **HALT**: significant regression.
6. Otherwise → **HOLD**: the new version looks worse but the difference is not significant yet.
