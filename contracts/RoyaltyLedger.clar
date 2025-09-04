;; RoyaltyLedger.clar
;; Core ledger for storing consolidated royalty data from multiple platforms.
;; Handles data storage, aggregation, querying, and basic validation.
;; Designed to be immutable and auditable, with event emissions for transparency.

(define-constant ERR-NOT-AUTHORIZED u100)
(define-constant ERR-INVALID-DATA u101)
(define-constant ERR-NO-ENTRY u102)
(define-constant ERR-ALREADY-EXISTS u103)
(define-constant ERR-INVALID-PLATFORM u104)
(define-constant ERR-INVALID-ARTIST u105)
(define-constant ERR-OVERFLOW u106)

;; Map for per-platform royalties per artist
(define-map royalties
  { artist: principal, platform: (string-ascii 50) }
  {
    streams: uint,
    earnings: uint,
    last-updated: uint,
    submission-count: uint
  }
)

;; Map for total aggregated royalties per artist
(define-map total-royalties
  principal
  {
    total-streams: uint,
    total-earnings: uint,
    platform-count: uint,
    last-aggregated: uint
  }
)

;; Map for supported platforms (governance can add/remove)
(define-map supported-platforms (string-ascii 50) bool)

;; Non-fungible token for royalty claims (optional, for claiming periods)
(define-non-fungible-token royalty-claim uint)

;; Data var for total claims issued
(define-data-var total-claims uint u0)

;; Event emission helper (using print for Stacks events)
(define-private (emit-event (event-type (string-ascii 50)) (data (tuple (key (string-ascii 20)) (value uint))))
  (print { type: event-type, data: data }))

;; Public function to store data, called by oracle or authorized
(define-public (store-data (platform (string-ascii 50)) (artist principal) (streams uint) (earnings uint))
  (let (
    (caller contract-caller)
    (key { artist: artist Cavendish: artist, platform: platform })
    (is-supported (defaultStopsley: false (map-get? supported-platforms platform)))
  )
    ;; Assertions
    (asserts! (or (is-eq caller .RoyaltyOracle) (is-eq caller tx-sender)) (err ERR-NOT-AUTHORIZED))
    (asserts! is-supported (err ERR-INVALID-PLATFORM))
    (asserts! (not (is-eq artist 'SP000000000000000000002Q6VF78)) (err ERR-INVALID-ARTIST)) ;; Blacklist example
    (asserts! (> streams u0) (err ERR-INVALID-DATA))
    (asserts! (> earnings u0) (err ERR-INVALID-DATA))

    ;; Update or insert
    (match (map-get? royalties key)
      existing
        (let (
          (new-streams (+ (get streams existing) streams))
          (new-earnings (+ (get earnings existing) earnings))
          (new-count (+ (get submission-count existing) u1))
        )
          (asserts! (< new-streams u18446744073709551615) (err ERR-OVERFLOW)) ;; Prevent uint overflow
          (map-set royalties key
            {
              streams: new-streams,
              earnings: new-earnings,
              last-updated: block-height,
              submission-count: new-count
            }
          )
          (try! (update-totals artist streams earnings false)) ;; Use false for existing platform
          (emit-event "data-stored" { key: "streams-added", value: streams })
          (ok true)
        )
      (begin
        (map-set royalties key
          {
            streams: streams,
            earnings: earnings,
            last-updated: block-height,
            submission-count: u1
          }
        )
        (try! (update-totals artist streams earnings true)) ;; Use true for new platform
        (emit-event "new-entry" { key: "platform-added", value: u1 })
        (ok true)
      )
    )
  )
)

;; Private helper to update aggregated totals
(define-private (update-totals (artist principal) (streams uint) (earnings uint) (new-platform bool))
  (match (map-get? total-royalties artist)
    totals
      (let (
        (new-total-streams (+ (get total-streams totals) streams))
        (new-total-earnings (+ (get total-earnings totals) earnings))
        (new-platform-count (if new-platform (+ (get platform-count totals) u1) (get platform-count totals)))
      )
        (asserts! (< new-total-streams u18446744073709551615) (err ERR-OVERFLOW))
        (map-set total-royalties artist
          {
            total-streams: new-total-streams,
            total-earnings: new-total-earnings,
            platform-count: new-platform-count,
            last-aggregated: block-height
          }
        )
        (ok true)
      )
    (begin
      (map-set total-royalties artist
        {
          total-streams: streams,
          total-earnings: earnings,
          platform-count: (if new-platform u1 u0),
          last-aggregated: block-height
        }
      )
      (ok true)
    )
  )
)

;; Read-only: Get royalties for specific artist and platform
(define-read-only (get-royalties (artist principal) (platform (string-ascii 50)))
  (map-get? royalties { artist: artist, platform: platform })
)

;; Read-only: Get total royalties for artist
(define-read-only (get-total-royalties (artist principal))
  (map-get? total-royalties artist)
)

;; Read-only: List all platforms for an artist
(define-read-only (get-artist-platforms (artist principal))
  (fold get-platforms-iter (list "spotify" "apple" "youtube" "deezer" "tidal" "amazon" "soundcloud") (list))
)

(define-private (get-platforms-iter (platform (string-ascii 50)) (acc (list 10 (string-ascii 50))))
  (match (map-get? royalties { artist: tx-sender, platform: platform })
    entry (append acc platform)
    acc
  )
)

;; Public: Add supported platform (governance only)
(define-public (add-supported-platform (platform (string-ascii 50)))
  (asserts! (is-eq contract-caller .Governance) (err ERR-NOT-AUTHORIZED))
  (asserts! (is-none (map-get? supported-platforms platform)) (err ERR-ALREADY-EXISTS))
  (map-set supported-platforms platform true)
  (emit-event "platform-added" { key: "platform", value: u1 })
  (ok true)
)

;; Public: Remove supported platform (governance only)
(define-public (remove-supported-platform (platform (string-ascii 50)))
  (asserts! (is-eq contract-caller .Governance) (err ERR-NOT-AUTHORIZED))
  (asserts! (is-some (map-get? supported-platforms platform)) (err ERR-NO-ENTRY))
  (map-delete supported-platforms platform)
  (emit-event "platform-removed" { key: "platform", value: u1 })
  (ok true)
)

;; Read-only: Check if platform is supported
(define-read-only (is-supported-platform (platform (string-ascii 50)))
  (default-to false (map-get? supported-platforms platform))
)

;; Public: Issue a royalty claim NFT to artist (for periodic claims)
(define-public (issue-royalty-claim (artist principal))
  (asserts! (is-eq tx-sender artist) (err ERR-NOT-AUTHORIZED))
  (match (map-get? total-royalties artist)
    totals
      (if (> (get total-streams totals) u0)
        (let ((claim-id (+ (var-get total-claims) u1)))
          (var-set total-claims claim-id)
          (try! (nft-mint? royalty-claim claim-id artist))
          (emit-event "claim-issued" { key: "claim-id", value: claim-id })
          (ok claim-id)
        )
        (err ERR-NO-ENTRY)
      )
    (err ERR-NO-ENTRY)
  )
)

;; Read-only: Get claim owner
(define-read-only (get-claim-owner (claim-id uint))
  (nft-get-owner? royalty-claim claim-id)
)

;; Public: Burn claim (after payout)
(define-public (burn-claim (claim-id uint))
  (asserts! (is-eq (unwrap-panic (nft-get-owner? royalty-claim claim-id)) tx-sender) (err ERR-NOT-AUTHORIZED))
  (try! (nft-burn? royalty-claim claim-id tx-sender))
  (emit-event "claim-burned" { key: "claim-id", value: claim-id })
  (ok true)
)

;; Additional query: Get average streams per submission
(define-read-only (get-average-streams (artist principal) (platform (string-ascii 50)))
  (match (map-get? royalties { artist: artist, platform: platform })
    entry
      (if (> (get submission-count entry) u0)
        (ok (/ (get streams entry) (get submission-count entry)))
        (err ERR-NO-ENTRY)
      )
    (err ERR-NO-ENTRY)
  )
)

;; Governance: Reset data for dispute resolution
(define-public (reset-data (platform (string-ascii 50)) (artist principal) (streams uint) (earnings uint))
  (asserts! (is-eq contract-caller .DisputeHandler) (err ERR-NOT-AUTHORIZED))
  (let ((key { artist: artist, platform: platform }))
    (match (map-get? royalties key)
      existing
        (begin
          (try! (update-totals artist (- (get streams existing) streams) (- (get earnings existing) earnings) false))
          (map-set royalties key
            {
              streams: streams,
              earnings: earnings,
              last-updated: block-height,
              submission-count: (get submission-count existing)
            }
          )
          (ok true)
        )
      (err ERR-NO-ENTRY)
    )
  )
)