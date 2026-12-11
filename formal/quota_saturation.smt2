; quota_saturation.smt2 -- SMT-LIB2 proof of the single-request quota
; saturation safety invariant implemented in common/quota_math.go.
;
; Every unknown is the negation of an obligation over an arbitrary input, so
; `check-sat` = unsat means the obligation holds for all inputs in the model.
; Run with formal/verify.sh (it fails on any sat/unknown).
;
; ============================================================================
; What is modeled (source: common/quota_math.go, branch mp)
; ============================================================================
; saturateQuotaBounded (quota_math.go:86-100) switches in this order:
;
;   1. math.IsNaN(value)                 -> return 0,        kind "nan"
;   2. value >  float64(MaxQuota)        -> return MaxQuota,  kind "overflow"
;   3. value <  float64(MinQuota)        -> return MinQuota,  kind "underflow"
;   4. otherwise                         -> return int(value), no clamp
;
; with MaxQuota = math.MaxInt32 = 2147483647 and
;      MinQuota = math.MinInt32 = -2147483648 (quota_math.go:14-15).
; QuotaFromFloat/QuotaFromFloatChecked/QuotaFromFloatStrict
; (quota_math.go:112-127) call saturateQuotaBounded with those bounds and a
; strict wrapper turns "clamp happened" into (0, *QuotaClamp) so a saturated
; value can never be silently accepted (quota_math.go:102-107).
;
; This single-request conversion is the billing safety bottleneck: every
; float product of price/ratio/user multiplier goes through it, and the
; documented invariant is that an oversized product saturates at the int32
; boundary instead of wrapping into a negative charge (a credit) and that a
; non-negative computed quota can never become negative.
;
; ============================================================================
; Model
; ============================================================================
; Float inputs are modeled as exact Reals `x`; NaN is a separate Boolean
; because SMT-LIB Reals cannot denote NaN/infinity. In-range float->int
; conversion truncates toward zero, modeled by trunc(x) below. The clamp
; marker is modeled as an integer kind (0 none, 1 overflow, 2 underflow,
; 3 nan) exactly matching QuotaClampKind.
;
; The integer/decimal entry point QuotaFromDecimal (quota_math.go:150-168,
; used through QuotaFromDecimalStrict) is modeled separately at the end:
; d.Round(0) is an integer n and saturate() is then applied to float64(n).
;
; ============================================================================
; Modeling assumptions and the float64 gap
; ============================================================================
; * The model is exact real arithmetic; Go evaluates on binary64. The gap is
;   benign for THIS helper because the helper performs no arithmetic on its
;   argument: it only compares it with the two int32 boundary constants, and
;   both 2147483647 and -2147483648 are exactly representable in binary64.
;   Hence for any concrete float64 input v the helper takes the same branch
;   as the model applied to the exact real value of v, and the in-range
;   conversion int(v) truncates toward zero exactly as trunc(v) does.
;   Float rounding inside the CALLER's computation (price * ratio, image n,
;   ...) is outside this file; the helper contract proven here means any
;   float64 that reaches it, including a +/-Inf produced by caller overflow,
;   is saturated instead of wrapping.
; * NaN is not an SMT Real. It is modeled by the Boolean `nan` that selects
;   Go's first switch arm, which returns 0 and reports kind "nan".
; * +Inf / -Inf are not SMT Reals either. IEEE-754 ordering gives
;   +Inf > MaxQuota and -Inf < MinQuota, so infinity follows the overflow /
;   underflow arm for any argument; the branch-local proofs below are over
;   all Reals and document that infinities take the same arms.
; * Go `int` is 64-bit on the supported targets; the proofs show the result
;   always lies in [-2^31, 2^31-1], so the final conversion is exact and the
;   value is safe for int32 consumers (DB columns, logs, price fields).
; * QuotaFromDecimal: d.Round(0) always yields an integer decimal n. If
;   |n| <= 2^53 then float64(n) is exact (and |n| <= 2^31 here, so exact).
;   If n leaves the int32 range, the nearest binary64 value is still beyond
;   the boundary (the gap at 2^31 is 2^-21 and the gap at 2^53 is 2, both
;   smaller than the distance to 2^31-1 / -2^31), so clamp classification is
;   preserved for every integer n. HUGE n (> float64 max) becomes +/-Inf and
;   follows the overflow/underflow arm as above. The integer model at the end
;   is therefore an exact model of the decimal path.
; ============================================================================

(set-logic QF_LIRA)

; --- constants from common/quota_math.go:14-15 -----------------------------
(define-fun maxQuota () Int 2147483647)
(define-fun minQuota () Int (- 2147483648))

; float64 -> Go int conversion, truncating toward zero.
; SMT-LIB (to_int x) is floor(x); the negative branch mirrors it to truncate.
(define-fun trunc ((x Real)) Int
  (ite (>= x 0.0) (to_int x) (- (to_int (- x)))))

; saturateQuota(value) for a non-NaN value: int32 saturation, no wraparound.
(define-fun saturate ((x Real)) Int
  (ite (> x 2147483647.0) 2147483647
    (ite (< x (- 2147483648.0)) (- 2147483648)
      (trunc x))))

; QuotaClampKind as reported by QuotaClampChecked/Strict: 0 none, 1 overflow,
; 2 underflow. (3 = "nan" is added by the NaN-aware variant below.)
(define-fun clampKind ((x Real)) Int
  (ite (> x 2147483647.0) 1
    (ite (< x (- 2147483648.0)) 2 0)))

; NaN-aware variant matching the switch order in saturateQuotaBounded.
(define-fun saturateFull ((x Real) (nan Bool)) Int
  (ite nan 0 (saturate x)))

(define-fun clampKindFull ((x Real) (nan Bool)) Int
  (ite nan 3 (clampKind x)))

; strictQuota(): success means no clamp; on clamp the result is 0 plus a
; *QuotaClamp error, never the saturated boundary as a success value.
(define-fun strictOk ((x Real) (nan Bool)) Bool
  (= (clampKindFull x nan) 0))

(define-fun strictResult ((x Real) (nan Bool)) Int
  (ite (strictOk x nan) (saturateFull x nan) 0))

(declare-const x Real)
(declare-const y Real)
(declare-const nan Bool)

; ===========================================================================
; Obligation 1 -- result always lies in the int32 domain [MinQuota, MaxQuota].
; This is the "no overflowed value" half of the billing safety invariant: the
; saturated result can never be a wrapped 64-bit value.
; ===========================================================================
(push 1)
(assert (or (< (saturateFull x nan) (- 2147483648))
            (> (saturateFull x nan) 2147483647)))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 2 -- NaN fallback returns 0 and is reported as kind "nan".
; ===========================================================================
(push 1)
(assert (and nan
             (not (and (= (saturateFull x nan) 0)
                       (= (clampKindFull x nan) 3)))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 3 -- non-negative computed quota never becomes a negative charge.
; For every non-NaN input >= 0 (the documented domain) the result is >= 0;
; the underflow/NaN arms cannot be reached. This is the "never produce a
; credit from non-negative input" invariant.
; ===========================================================================
(push 1)
(assert (and (not nan) (>= x 0.0) (< (saturateFull x nan) 0)))
(check-sat)
(pop 1)
(push 1)
(assert (and (not nan) (>= x 0.0)
             (or (= (clampKindFull x nan) 2) (= (clampKindFull x nan) 3))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 4 -- above-bound inputs take exactly the overflow arm: result is
; MaxQuota and kind "overflow", for every Real above the boundary (this
; includes values whose caller-side product overflowed to +Inf).
; ===========================================================================
(push 1)
(assert (and (> x 2147483647.0)
             (not (and (= (saturate x) 2147483647)
                       (= (clampKind x) 1)))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 5 -- below-bound inputs take exactly the underflow arm: result is
; MinQuota and kind "underflow" (includes -Inf).
; ===========================================================================
(push 1)
(assert (and (< x (- 2147483648.0))
             (not (and (= (saturate x) (- 2147483648))
                       (= (clampKind x) 2)))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 6 -- in-range values are not clamped and convert by truncation
; toward zero (no off-by-one, no rounding change on the QuotaFromFloat path).
; ===========================================================================
(push 1)
(assert (and (<= x 2147483647.0) (>= x (- 2147483648.0))
             (not (and (= (saturate x) (trunc x))
                       (= (clampKind x) 0)))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 7 -- clamp marker is reported iff the input is out of range
; (for non-NaN inputs): no silent saturation and no spurious anomaly.
; ===========================================================================
(push 1)
(assert (and (not nan)
             (not (= (strictOk x nan)
                     (and (<= x 2147483647.0) (>= x (- 2147483648.0)))))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 8 -- strict conversions never accept a saturated value as
; success: on any clamp/NaN the strict result is 0 and reports an error; on
; success it equals the checked value and is in range.
; ===========================================================================
(push 1)
(assert (and (strictOk x nan)
             (not (and (= (strictResult x nan) (saturateFull x nan))
                       (<= (strictResult x nan) 2147483647)
                       (>= (strictResult x nan) (- 2147483648))))))
(check-sat)
(pop 1)
(push 1)
(assert (and (not (strictOk x nan))
             (not (= (strictResult x nan) 0))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 9 -- saturation is monotone: a larger computed quota can never
; produce a smaller charge (rules out branch-order/wrap inversions).
; ===========================================================================
(push 1)
(assert (and (<= x y) (> (saturate x) (saturate y))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 10 -- documented domain [0, 2^63]: result is in [0, MaxQuota]
; and above MaxQuota the value is exactly MaxQuota (not a wrapped negative).
; ===========================================================================
(push 1)
(assert (and (>= x 0.0) (<= x 9223372036854775808.0)
             (not (and (<= (saturate x) 2147483647)
                       (>= (saturate x) 0)
                       (=> (> x 2147483647.0) (= (saturate x) 2147483647))))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 11 -- ground checks matching common/quota_math_test.go:
; truncation semantics, NaN, and infinity-equivalent overflow arm.
; ===========================================================================
(push 1) (assert (not (= (saturate 42.9) 42))) (check-sat) (pop 1)
(push 1) (assert (not (= (saturate (- 42.9)) (- 42)))) (check-sat) (pop 1)
(push 1) (assert (not (= (saturate 0.4) 0))) (check-sat) (pop 1)
(push 1) (assert (not (= (saturateFull 0.0 true) 0))) (check-sat) (pop 1)
(push 1) (assert (not (= (saturate 2147483647.0) 2147483647))) (check-sat) (pop 1)
(push 1) (assert (not (= (saturate (- 2147483648.0)) (- 2147483648)))) (check-sat) (pop 1)
(push 1) (assert (not (= (saturate 2147483648.0) 2147483647))) (check-sat) (pop 1)
(push 1) (assert (not (= (saturate (- 2147483649.0)) (- 2147483648)))) (check-sat) (pop 1)
(push 1) (assert (not (= (saturate 2000.0) 2000))) (check-sat) (pop 1)

; ===========================================================================
; Obligation 12 -- decimal integer core (QuotaFromDecimal / *Strict).
; d.Round(0) is an integer n; the decimal path is exactly this integer model
; (assumption proven by the boundary-spacing argument in the header).
; Bounds, non-negativity, identity and clamp arms all hold for every Int.
; ===========================================================================
(define-fun saturateDecimalInt ((n Int)) Int
  (ite (> n 2147483647) 2147483647
    (ite (< n (- 2147483648)) (- 2147483648) n)))

(declare-const n Int)
(declare-const m Int)

; range
(push 1)
(assert (or (< (saturateDecimalInt n) (- 2147483648))
            (> (saturateDecimalInt n) 2147483647)))
(check-sat)
(pop 1)
; non-negative input -> non-negative result (no credit from a non-negative product)
(push 1)
(assert (and (>= n 0) (< (saturateDecimalInt n) 0)))
(check-sat)
(pop 1)
; in-range identity
(push 1)
(assert (and (<= n 2147483647) (>= n (- 2147483648))
             (not (= (saturateDecimalInt n) n))))
(check-sat)
(pop 1)
; exact clamp arms
(push 1)
(assert (and (> n 2147483647)
             (not (= (saturateDecimalInt n) 2147483647))))
(check-sat)
(pop 1)
(push 1)
(assert (and (< n (- 2147483648))
             (not (= (saturateDecimalInt n) (- 2147483648)))))
(check-sat)
(pop 1)
; monotone in the decimal domain
(push 1)
(assert (and (<= n m) (> (saturateDecimalInt n) (saturateDecimalInt m))))
(check-sat)
(pop 1)
