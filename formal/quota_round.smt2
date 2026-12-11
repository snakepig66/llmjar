; quota_round.smt2 -- SMT-LIB2 proof of the quota rounding + saturation
; safety invariant implemented in common/quota_math.go.
;
; Every unknown is the negation of an obligation over an arbitrary input, so
; `check-sat` = unsat means the obligation holds for all inputs in the model.
; Run with formal/verify.sh (it fails on any sat/unknown).
;
; ============================================================================
; What is modeled (source: common/quota_math.go, branch mp)
; ============================================================================
; QuotaRound/QuotaRoundChecked/QuotaRoundStrict (quota_math.go:129-148) call
;
;     saturateQuota(math.Round(value), "QuotaRound")
;
; where saturateQuotaBounded (quota_math.go:86-100) switches in this order:
;   NaN -> 0 / "nan";
;   > MaxQuota  -> MaxQuota / "overflow";
;   < MinQuota  -> MinQuota / "underflow";
;   otherwise   -> int(value), no clamp.
;
; `math.Round` rounds half away from zero. Tiered billing, settlement and
; breakdown validation all use this path, so the invariant is: any rounded
; quota (including an oversized product) lands inside the int32 domain and
; never wraps, and the strict wrapper can never accept a saturated boundary
; as a successful charge.
;
; ============================================================================
; Model
; ============================================================================
; roundAway(x) is the integer obtained from an exact Real x by rounding to the
; nearest integer with exact halves away from zero:
;   x >= 0 -> floor(x + 1/2)
;   x <  0 -> ceil(x - 1/2) = -floor(-x + 1/2)
; satRound then bounds that integer to [MinQuota, MaxQuota], exactly as the
; Go helper compares the rounded float64 with the int32 boundaries.
;
; ============================================================================
; Modeling assumptions and the float64 gap
; ============================================================================
; * Exact reals are used; Go evaluates on binary64. math.Round(v) for a
;   binary64 v is the nearest integer with exact halves away from zero of the
;   exact real value of v (ties are representable only below 2^52), and the
;   rounded value is exactly representable whenever it is small; for huge v
;   (>= 2^52) v is already an integer and round(v) = v. The rounded value is
;   compared with the exactly representable int32 boundary constants, so the
;   branch taken by Go agrees with this integer model for every float64 input.
; * NaN is modeled by the Boolean `nan` selecting Go's first switch arm.
; * +/-Inf (caller overflow) are not SMT Reals; IEEE-754 ordering makes
;   +Inf > MaxQuota and -Inf < MinQuota, so they take the same overflow /
;   underflow arms modeled below.
; * Note the intended difference from QuotaFromFloat: because rounding is
;   applied first, a value slightly ABOVE MaxQuota (less than MaxQuota+0.5)
;   rounds back into range and is returned as MaxQuota WITHOUT a clamp marker
;   (obligation 6). This is safe - the result is still the boundary - and is
;   asserted explicitly so the behavior is a verified contract, not a quirk.
; * Go `int` is 64-bit on supported targets; the result is proven to lie in
;   [-2^31, 2^31-1], so the conversion is exact.
; ============================================================================

(set-logic QF_LIRA)

; --- constants from common/quota_math.go:14-15 -----------------------------
(define-fun maxQuota () Int 2147483647)
(define-fun minQuota () Int (- 2147483648))

; |x| over the reals, used for the nearest-integer property.
(define-fun AbsF ((x Real)) Real (ite (>= x 0.0) x (- x)))

; math.Round: nearest integer, exact halves away from zero.
(define-fun roundAway ((x Real)) Int
  (ite (>= x 0.0)
       (to_int (+ x (/ 1.0 2.0)))
       (- (to_int (+ (- x) (/ 1.0 2.0))))))

; QuotaRound(value): int32 saturation applied to the rounded value.
(define-fun satRound ((x Real)) Int
  (ite (> (roundAway x) 2147483647) 2147483647
    (ite (< (roundAway x) (- 2147483648)) (- 2147483648)
      (roundAway x))))

; QuotaClampKind for the rounding path: 0 none, 1 overflow, 2 underflow.
(define-fun clampKindRound ((x Real)) Int
  (ite (> (roundAway x) 2147483647) 1
    (ite (< (roundAway x) (- 2147483648)) 2 0)))

; NaN-aware variants matching saturateQuotaBounded's switch order.
(define-fun satRoundFull ((x Real) (nan Bool)) Int
  (ite nan 0 (satRound x)))

(define-fun clampKindRoundFull ((x Real) (nan Bool)) Int
  (ite nan 3 (clampKindRound x)))

; strictQuota(): success iff no clamp; a clamp returns (0, error).
(define-fun strictOkRound ((x Real) (nan Bool)) Bool
  (= (clampKindRoundFull x nan) 0))

(define-fun strictResultRound ((x Real) (nan Bool)) Int
  (ite (strictOkRound x nan) (satRoundFull x nan) 0))

(declare-const x Real)
(declare-const y Real)
(declare-const nan Bool)

; ===========================================================================
; Obligation 1 -- the rounded-and-saturated result always lies in int32.
; This is the "no overflowed value" safety invariant for every tiered billing
; and settlement caller of QuotaRound.
; ===========================================================================
(push 1)
(assert (or (< (satRoundFull x nan) (- 2147483648))
            (> (satRoundFull x nan) 2147483647)))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 2 -- NaN falls back to 0 and is reported as kind "nan".
; ===========================================================================
(push 1)
(assert (and nan
             (not (and (= (satRoundFull x nan) 0)
                       (= (clampKindRoundFull x nan) 3)))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 3 -- a non-negative computed quota never becomes negative, and
; the underflow/NaN arms are unreachable for it (overflow stays possible and
; is reported).
; ===========================================================================
(push 1)
(assert (and (not nan) (>= x 0.0) (< (satRoundFull x nan) 0)))
(check-sat)
(pop 1)
(push 1)
(assert (and (not nan) (>= x 0.0)
             (or (= (clampKindRoundFull x nan) 2)
                 (= (clampKindRoundFull x nan) 3))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 4 -- in-range inputs are rounded but not clamped, and the
; rounded value stays in range (no off-by-one at the boundaries).
; ===========================================================================
(push 1)
(assert (and (<= x 2147483647.0) (>= x (- 2147483648.0))
             (not (and (= (satRound x) (roundAway x))
                       (= (clampKindRound x) 0)))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 5 -- exact clamp arms: when the ROUNDED value leaves the int32
; range, the result is exactly the boundary with the documented kind (this is
; the no-wraparound guarantee at the boundary after rounding).
; ===========================================================================
(push 1)
(assert (and (> (roundAway x) 2147483647)
             (not (and (= (satRound x) 2147483647)
                       (= (clampKindRound x) 1)))))
(check-sat)
(pop 1)
(push 1)
(assert (and (< (roundAway x) (- 2147483648))
             (not (and (= (satRound x) (- 2147483648))
                       (= (clampKindRound x) 2)))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 6 -- a value just above MaxQuota rounds back into range and is
; returned as MaxQuota without a clamp marker (documented deliberate
; difference from QuotaFromFloat); symmetric just below MinQuota. The result
; is still the safe boundary, so no billing invariant is weakened.
; ===========================================================================
(push 1)
(assert (and (> x 2147483647.0) (< x 2147483647.5)
             (not (and (= (satRound x) 2147483647)
                       (= (clampKindRound x) 0)))))
(check-sat)
(pop 1)
(push 1)
(assert (and (< x (- 2147483648.0)) (> x (- 2147483648.5))
             (not (and (= (satRound x) (- 2147483648))
                       (= (clampKindRound x) 0)))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 7 -- half-away-from-zero rounding at exact ties, modeled for an
; arbitrary integer k with x = k + 1/2:
;   k >= 0 -> roundAway = k + 1   (positive tie rounds up/away)
;   k <  0 -> roundAway = k       (negative tie rounds down/away)
; ===========================================================================
(declare-const k Int)
(push 1)
(assert (and (>= k 0)
             (= x (+ (to_real k) (/ 1.0 2.0)))
             (not (= (roundAway x) (+ k 1)))))
(check-sat)
(pop 1)
(push 1)
(assert (and (< k 0)
             (= x (+ (to_real k) (/ 1.0 2.0)))
             (not (= (roundAway x) k))))
(check-sat)
(pop 1)
; ground checks matching common/quota_math_test.go:36-38
(push 1) (assert (not (= (roundAway 41.5) 42))) (check-sat) (pop 1)
(push 1) (assert (not (= (roundAway 42.5) 43))) (check-sat) (pop 1)
(push 1) (assert (not (= (roundAway (- 42.5)) (- 43)))) (check-sat) (pop 1)

; ===========================================================================
; Obligation 8 -- rounding is nearest: the result differs from the input by
; at most 1/2, so saturation is the only transformation that changes the
; magnitude materially.
; ===========================================================================
(push 1)
(assert (> (AbsF (- (to_real (roundAway x)) x)) (/ 1.0 2.0)))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 9 -- monotonicity of rounding and of the saturated result: a
; larger computed quota never produces a smaller charge.
; ===========================================================================
(push 1)
(assert (and (<= x y) (> (roundAway x) (roundAway y))))
(check-sat)
(pop 1)
(push 1)
(assert (and (<= x y) (> (satRound x) (satRound y))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 10 -- documented domain [0, 2^63]: result is in [0, MaxQuota].
; ===========================================================================
(push 1)
(assert (and (>= x 0.0) (<= x 9223372036854775808.0)
             (not (and (<= (satRound x) 2147483647)
                       (>= (satRound x) 0)))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 11 -- ground boundary checks: exact ties at the int32 edges are
; clamped to the boundary rather than wrapping (max + 0.5 rounds to max + 1
; and saturates to max; symmetric at min).
; ===========================================================================
(push 1)
(assert (not (and (= (satRound 2147483647.5) 2147483647)
                  (= (clampKindRound 2147483647.5) 1))))
(check-sat)
(pop 1)
(push 1) (assert (not (= (satRound 2147483647.499999) 2147483647))) (check-sat) (pop 1)
(push 1) (assert (not (= (satRound (- 2147483648.5)) (- 2147483648)))) (check-sat) (pop 1)
(push 1) (assert (not (= (satRound (- 2147483648.499999)) (- 2147483648)))) (check-sat) (pop 1)

; ===========================================================================
; Obligation 12 -- strict wrapper: success iff no clamp; on success the
; result is the checked boundary-safe value, on a clamp it is 0 and an error
; is reported. A saturated boundary can never be silently accepted.
; ===========================================================================
(push 1)
(assert (and (strictOkRound x nan)
             (not (and (= (strictResultRound x nan) (satRoundFull x nan))
                       (<= (strictResultRound x nan) 2147483647)
                       (>= (strictResultRound x nan) (- 2147483648))))))
(check-sat)
(pop 1)
(push 1)
(assert (and (not (strictOkRound x nan))
             (not (= (strictResultRound x nan) 0))))
(check-sat)
(pop 1)
