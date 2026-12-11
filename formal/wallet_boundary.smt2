; wallet_boundary.smt2 -- SMT-LIB2 proof of the wallet/top-up quota boundary
; contracts implemented in common/quota_math.go.
;
; Every unknown is the negation of an obligation over an arbitrary input, so
; `check-sat` = unsat means the obligation holds for all inputs in the model.
; Run with formal/verify.sh (it fails on any sat/unknown).
;
; ============================================================================
; What is modeled (source: common/quota_math.go, branch mp)
; ============================================================================
; Constants (quota_math.go:14-17):
;   MaxWalletQuota = 1<<53 - 1 = 9007199254740991   (JavaScript-safe integer)
;   (single-request MaxQuota/MinQuota = int32 are proven in the other files)
;
; ValidateWalletQuota (quota_math.go:19-27):
;   if quota > MaxWalletQuota -> error
;   else                      -> nil
;   i.e. it enforces the shared UPPER bound only. Negative balances are valid
;   by design because billing may temporarily overdraw a wallet; callers that
;   accept credits (top-ups, redemptions, manual adjustments) apply their own
;   positive check on top of this (e.g. model/redemption.go:184-197,
;   model/user_quota_adjustment.go:38-44). This file proves the helper's real
;   contract plus the caller-side positive-credit lemma.
;
; WalletQuotaFromDecimalStrict (quota_math.go:170-175):
;   f, _ := d.Round(0).Float64()
;   saturateQuotaBounded(f, "WalletQuotaFromDecimal", MaxWalletQuota, -MaxWalletQuota)
;   then strictQuota: clamp -> (0, *QuotaClamp error), no clamp -> (int(f), nil).
;   saturateQuotaBounded's arms (quota_math.go:86-100), in order:
;   NaN -> 0/"nan"; f > MaxWalletQuota -> MaxWalletQuota/"overflow";
;   f < -MaxWalletQuota -> -MaxWalletQuota/"underflow"; else int(f).
;
; ============================================================================
; Model
; ============================================================================
; The decimal is rounded to an integer m; the float64 conversion and the
; switch are modeled on Int m (the "integer core") with the clamp kind
; 0 none / 1 overflow / 2 underflow, and NaN / +/-Inf handled by explicit
; flags because they are not Int values.
;
; ============================================================================
; Modeling assumptions and the float64 gap
; ============================================================================
; * d.Round(0) always yields an integer decimal m, so the only float step is
;   float64(m). That conversion is exact for |m| <= 2^53. It can round for
;   |m| > 2^53, but it cannot cross the boundaries modelled here: neighbours
;   of 2^53-1 in binary64 are 2^53-2 and 2^53, and any m >= 2^53 rounds to a
;   binary64 >= 2^53 > MaxWalletQuota, while any m <= -2^53 rounds to a
;   binary64 <= -2^53 < -MaxWalletQuota; m in [-2^53+1, 2^53-1] is exact.
;   Therefore the clamp classification (and the returned integer) for every
;   decimal input equals the Int model below, and the returned value is
;   always exactly representable as float64 / JavaScript Number.
; * A decimal magnitude beyond float64's range makes Float64() return
;   +Inf/-Inf; those take the overflow/underflow arm, modeled by the
;   posInf/negInf flags (IEEE ordering).
; * shopspring/decimal has no NaN (NewFromFloat panics on NaN/Inf), so NaN
;   cannot reach WalletQuotaFromDecimalStrict; the NaN arm is still proven
;   because it is part of the shared saturateQuotaBounded contract.
; * ValidateWalletQuota takes a Go int, so NaN/Inf are type-level impossible;
;   the proof covers every int value, including the huge ones a *uint JSON
;   decode can wrap to (billing rules: an upper bound is mandatory).
; * Go `int` is 64-bit on supported targets; all returned values are proven
;   inside [-2^53+1, 2^53-1], the JavaScript-safe integer domain.
; ============================================================================

(set-logic QF_LIA)

; --- constants from common/quota_math.go:14-17 -----------------------------
(define-fun maxWallet () Int 9007199254740991)      ; 1<<53 - 1
(define-fun jsSafeLimit () Int 9007199254740992)    ; 1<<53 (exclusive bound)

; --- ValidateWalletQuota ---------------------------------------------------
; The helper returns nil (accepted) iff the quota does not exceed the bound.
(define-fun validateAccept ((q Int)) Bool
  (not (> q maxWallet)))

; --- WalletQuotaFromDecimalStrict on its integer core ----------------------
(define-fun walletClampKind ((m Int)) Int
  (ite (> m maxWallet) 1
    (ite (< m (- maxWallet)) 2 0)))

(define-fun walletClamped ((m Int)) Bool
  (not (= (walletClampKind m) 0)))

; *QuotaClamp.Clamped / the value returned by the *Checked variant.
(define-fun walletChecked ((m Int)) Int
  (ite (> m maxWallet) maxWallet
    (ite (< m (- maxWallet)) (- maxWallet) m)))

; strictQuota(): clamp -> 0 (plus typed error); success -> the converted value.
(define-fun walletStrictOk ((m Int)) Bool
  (not (walletClamped m)))

(define-fun walletStrictResult ((m Int)) Int
  (ite (walletStrictOk m) m 0))

; --- extended shared-contract model for NaN / +/-Inf -----------------------
; Exactly one of (nan, posInf, negInf) is meaningful at a time; the model
; mirrors the switch order (NaN first, then the two order comparisons).
(define-fun walletCheckedExt ((m Int) (nan Bool) (posInf Bool) (negInf Bool)) Int
  (ite nan 0
    (ite posInf maxWallet
      (ite negInf (- maxWallet) (walletChecked m)))))

(define-fun walletClampKindExt ((m Int) (nan Bool) (posInf Bool) (negInf Bool)) Int
  (ite nan 3
    (ite posInf 1
      (ite negInf 2 (walletClampKind m)))))

(define-fun walletStrictOkExt ((m Int) (nan Bool) (posInf Bool) (negInf Bool)) Bool
  (= (walletClampKindExt m nan posInf negInf) 0))

(declare-const q Int)
(declare-const m Int)
(declare-const n Int)
(declare-const nan Bool)
(declare-const posInf Bool)
(declare-const negInf Bool)

; ===========================================================================
; Obligation 1 -- ValidateWalletQuota accepts exactly {q | q <= MaxWalletQuota}.
; ===========================================================================
(push 1)
(assert (not (= (validateAccept q) (<= q maxWallet))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 2 -- ValidateWalletQuota rejects exactly the values above the
; JavaScript-safe upper bound; a wrapped huge int cannot slip through.
; ===========================================================================
(push 1)
(assert (not (= (not (validateAccept q)) (> q maxWallet))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 3 -- every accepted quota is <= 1<<53 - 1, i.e. exactly
; representable as float64 and safe as a JavaScript Number (no precision or
; JSON round-trip wraparound in wallet mutations).
; ===========================================================================
(push 1)
(assert (and (validateAccept q) (>= q jsSafeLimit)))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 4 -- WalletQuotaFromDecimalStrict accepts exactly the strict
; range [-MaxWalletQuota, MaxWalletQuota]:
;   accepted        <=> -M <= m <= M
;   clamped/error   <=> m > M  or  m < -M
; ===========================================================================
(push 1)
(assert (not (= (walletStrictOk m)
                (and (<= (- maxWallet) m) (<= m maxWallet)))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 5 -- on success the returned quota equals the rounded decimal;
; on a clamp the strict result is 0 (never a saturated boundary returned as a
; successful charge).
; ===========================================================================
(push 1)
(assert (and (walletStrictOk m) (not (= (walletStrictResult m) m))))
(check-sat)
(pop 1)
(push 1)
(assert (and (walletClamped m) (not (= (walletStrictResult m) 0))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 6 -- the *Checked value is always inside [-M, M] (no integer
; wraparound on either side) and therefore inside the JS-safe domain.
; ===========================================================================
(push 1)
(assert (or (> (walletChecked m) maxWallet)
            (< (walletChecked m) (- maxWallet))))
(check-sat)
(pop 1)
(push 1)
(assert (or (>= (walletChecked m) jsSafeLimit) (<= (walletChecked m) (- jsSafeLimit))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 7 -- exact clamp arms and kinds: above the bound saturates to
; MaxWalletQuota with kind "overflow"; below -MaxWalletQuota saturates to
; -MaxWalletQuota with kind "underflow"; in range is unchanged (kind none).
; ===========================================================================
(push 1)
(assert (and (> m maxWallet)
             (not (and (= (walletChecked m) maxWallet)
                       (= (walletClampKind m) 1)))))
(check-sat)
(pop 1)
(push 1)
(assert (and (< m (- maxWallet))
             (not (and (= (walletChecked m) (- maxWallet))
                       (= (walletClampKind m) 2)))))
(check-sat)
(pop 1)
(push 1)
(assert (and (<= (- maxWallet) m) (<= m maxWallet)
             (not (and (= (walletChecked m) m)
                       (= (walletClampKind m) 0)))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 8 -- the two entry points agree: a successful strict conversion
; always passes ValidateWalletQuota (so no conversion can bypass the shared
; upper bound), and an accepted ValidateWalletQuota value never exceeds what
; the strict converter would accept (it only lacks the lower bound).
; ===========================================================================
(push 1)
(assert (and (walletStrictOk m) (not (validateAccept (walletStrictResult m)))))
(check-sat)
(pop 1)
(push 1)
(assert (and (validateAccept q) (> q maxWallet)))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 9 -- caller-side positive-credit lemma: a value accepted as a
; positive credit (0 < m <= M) is a successful strict conversion that returns
; exactly m. Negative in-range values remain accepted by the helper because
; negative balances/overdrafts are valid; positivity is the caller's check.
; ===========================================================================
(push 1)
(assert (and (> n 0) (<= n maxWallet)
             (not (and (walletStrictOk n) (= (walletStrictResult n) n)))))
(check-sat)
(pop 1)
; the helper alone does not reject negative balances (documented by design)
(push 1)
(assert (not (walletStrictOk (- 1))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 10 -- boundary ground checks: M accepted, M+1 rejected, -M
; accepted, -M-1 rejected.
; ===========================================================================
(push 1) (assert (not (and (walletStrictOk maxWallet) (validateAccept maxWallet)))) (check-sat) (pop 1)
(push 1) (assert (not (and (walletClamped (+ maxWallet 1))
                           (= (walletClampKind (+ maxWallet 1)) 1)
                           (= (walletChecked (+ maxWallet 1)) maxWallet)))) (check-sat) (pop 1)
(push 1) (assert (not (and (walletStrictOk (- maxWallet)) (validateAccept (- maxWallet))))) (check-sat) (pop 1)
(push 1) (assert (not (and (walletClamped (- (- maxWallet) 1))
                           (= (walletClampKind (- (- maxWallet) 1)) 2)
                           (= (walletChecked (- (- maxWallet) 1)) (- maxWallet))))) (check-sat) (pop 1)
; huge int values cannot pass the upper bound (the rejection is proven above;
; the negative int64 extreme is accepted by design because wallets may overdraft)
(push 1) (assert (validateAccept 9223372036854775807)) (check-sat) (pop 1)
(push 1) (assert (not (validateAccept (- 9223372036854775808)))) (check-sat) (pop 1)

; ===========================================================================
; Obligation 11 -- shared saturateQuotaBounded contract for NaN: rejected by
; the strict converter, *Checked value 0, kind "nan". (Unreachable through
; shopspring/decimal, proven because the shared contract says so.)
; ===========================================================================
(push 1)
(assert (and nan
             (or (walletStrictOkExt m nan posInf negInf)
                 (not (= (walletCheckedExt m nan posInf negInf) 0))
                 (not (= (walletClampKindExt m nan posInf negInf) 3)))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 12 -- shared saturateQuotaBounded contract for +Inf/-Inf: both
; are out of range and are reported as overflow/underflow clamps, so a decimal
; magnitude that overflows float64 can never be accepted.
; ===========================================================================
(push 1)
(assert (and posInf (not nan) (not negInf)
             (or (walletStrictOkExt m nan posInf negInf)
                 (not (= (walletCheckedExt m nan posInf negInf) maxWallet))
                 (not (= (walletClampKindExt m nan posInf negInf) 1)))))
(check-sat)
(pop 1)
(push 1)
(assert (and negInf (not nan) (not posInf)
             (or (walletStrictOkExt m nan posInf negInf)
                 (not (= (walletCheckedExt m nan posInf negInf) (- maxWallet)))
                 (not (= (walletClampKindExt m nan posInf negInf) 2)))))
(check-sat)
(pop 1)

; ===========================================================================
; Obligation 13 -- no silent saturation: whenever the extended conversion
; reports success the returned value is inside [-M, M] (the *Checked value and
; the strict result coincide), so a saturated boundary is never accepted.
; ===========================================================================
(push 1)
(assert (and (walletStrictOkExt m nan posInf negInf)
             (not (and (= (walletCheckedExt m nan posInf negInf) m)
                       (<= m maxWallet) (>= m (- maxWallet))))))
(check-sat)
(pop 1)
