;; RoyaltyOracle.clar
;; Handles secure ingestion of royalty data from off-chain sources.
;; Supports multiple oracles, signature verification, rate limiting, and cross-contract calls.
;; Ensures data integrity with validations and events.

(define-constant ERR-INVALID-SUBMITTER u200)
(define-constant ERR-INVALID-DATA u201)
(define-constant ERR-RATE-LIMIT u202)
(define-constant ERR-INVALID-SIGNATURE u203)
(define-constant ERR-ALREADY-SUBMITTED u204)
(define-constant ERR-INVALID-PLATFORM u205)

;; Map for authorized oracles with their public keys (for sig verification)
(define-map authorized-oracles principal { pubkey: (buff 33), active: bool })

;; Map for last submission per oracle per platform
(define-map last-submissions { oracle: principal, platform: (string-ascii 50) } { timestamp: uint, hash: (buff 32) })

;; Data var for submission cooldown (blocks)
(define-data-var submission-cooldown uint u10)

;; Data var for last global submission
(define-data-var last-global-submission uint u0)

;; Trait for ledger contract
(define-trait ledger-trait
  (
    (store-data ((string-ascii 50) principal uint uint) (response bool uint))
  )
)

;; Event emission
(define-private (emit-event (event-type (string-ascii 50)) (data (tuple (key (string-ascii 20)) (value uint))))
  (print { type: event-type, data: data }))

;; Public: Submit royalty data with signature for verification
(define-public (submit-royalty-data 
  (platform (string-ascii 50)) 
  (artist principal) 
  (streams uint) 
  (earnings uint)
  (signature (buff 65))
  (message-hash (buff 32))
)
  (let (
    (caller tx-sender)
    (oracle-info (map-get? authorized-oracles caller))
    (last-sub (map-get? last-submissions { oracle: caller, platform: platform }))
  )
    (asserts! (is-some oracle-info) (err ERR-INVALID-SUBMITTER))
    (asserts! (get active (unwrap-panic oracle-info)) (err ERR-INVALID-SUBMITTER))
    (asserts! (> streams u0) (err ERR-INVALID-DATA))
    (asserts! (> earnings u0) (err ERR-INVALID-DATA))
    ;; Rate limit check
    (asserts! (or (is-none last-sub) (>= (- block-height (get timestamp (unwrap-panic last-sub))) (var-get submission-cooldown))) (err ERR-RATE-LIMIT))
    ;; Verify signature (mocked here, in real use secp256k1-verify)
    (asserts! (is-eq (secp256k1-recover? message-hash signature) (ok (get pubkey (unwrap-panic oracle-info)))) (err ERR-INVALID-SIGNATURE))
    ;; Prevent duplicate hash
    (asserts! (not (is-eq (get hash (default-to { timestamp: u0, hash: 0x00 } last-sub)) message-hash)) (err ERR-ALREADY-SUBMITTED))

    ;; Call to ledger
    (try! (as-contract (contract-call? .RoyaltyLedger store-data platform artist streams earnings)))
    ;; Update last submission
    (map-set last-submissions { oracle: caller, platform: platform } { timestamp: block-height, hash: message-hash })
    (var-set last-global-submission block-height)
    (emit-event "data-submitted" { platform: platform, artist: artist, streams: streams })
    (ok true)
  )
)

;; Governance: Authorize new oracle
(define-public (authorize-oracle (oracle principal) (pubkey (buff 33)))
  (asserts! (is-eq contract-caller .Governance) (err ERR-INVALID-SUBMITTER))
  (asserts! (is-none (map-get? authorized-oracles oracle)) (err ERR-ALREADY-EXISTS))
  (map-set authorized-oracles oracle { pubkey: pubkey, active: true })
  (emit-event "oracle-authorized" { oracle: oracle })
  (ok true)
)

;; Governance: Deactivate oracle
(define-public (deactivate-oracle (oracle principal))
  (asserts! (is-eq contract-caller .Governance) (err ERR-INVALID-SUBMITTER))
  (match (map-get? authorized-oracles oracle)
    info
      (begin
        (map-set authorized-oracles oracle (merge info { active: false }))
        (emit-event "oracle-deactivated" { oracle: oracle })
        (ok true)
      )
    (err ERR-NO-ENTRY)
  )
)

;; Governance: Update cooldown
(define-public (update-cooldown (new-cooldown uint))
  (asserts! (is-eq contract-caller .Governance) (err ERR-INVALID-SUBMITTER))
  (asserts! (> new-cooldown u0) (err ERR-INVALID-DATA))
  (var-set submission-cooldown new-cooldown)
  (ok true)
)

;; Read-only: Get oracle info
(define-read-only (get-oracle-info (oracle principal))
  (map-get? authorized-oracles oracle)
)

;; Read-only: Get last submission for oracle and platform
(define-read-only (get-last-submission (oracle principal) (platform (string-ascii 50)))
  (map-get? last-submissions { oracle: oracle, platform: platform })
)

;; Read-only: Get global last submission
(define-read-only (get-last-global-submission)
  (var-get last-global-submission)
)

;; Public: Batch submit for multiple artists (efficiency)
(define-public (batch-submit 
  (platform (string-ascii 50)) 
  (entries (list 10 (tuple (artist principal) (streams uint) (earnings uint) (sig (buff 65)) (hash (buff 32)))))
)
  (fold batch-submit-iter entries (ok true))
)

(define-private (batch-submit-iter 
  (entry (tuple (artist principal) (streams uint) (earnings uint) (sig (buff 65)) (hash (buff 32))))
  (acc (response bool uint))
)
  (match acc
    success (submit-royalty-data (get platform tx-sender) (get artist entry) (get streams entry) (get earnings entry) (get sig entry) (get hash entry))
    error acc
  )
)

;; Additional: Verify submission hash off-chain style (for queries)
(define-read-only (compute-message-hash (platform (string-ascii 50)) (artist principal) (streams uint) (earnings uint))
  (sha256 (concat (concat (concat (to-consensus-buff? platform) (to-consensus-buff? artist)) (to-consensus-buff? streams)) (to-consensus-buff? earnings)))
)

;; Governance: Revoke authorization
(define-public (revoke-oracle (oracle principal))
  (asserts! (is-eq contract-caller .Governance) (err ERR-INVALID-SUBMITTER))
  (map-delete authorized-oracles oracle)
  (ok true)
)