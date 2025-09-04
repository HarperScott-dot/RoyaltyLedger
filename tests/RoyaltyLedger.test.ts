import { describe, expect, it, beforeEach } from "vitest";

// Interfaces for type safety
interface ClarityResponse<T> {
  ok: boolean;
  value: T | number; // number for error codes
}

interface RoyaltyEntry {
  streams: number;
  earnings: number;
  lastUpdated: number;
  submissionCount: number;
}

interface TotalRoyalties {
  totalStreams: number;
  totalEarnings: number;
  platformCount: number;
  lastAggregated: number;
}

interface ContractState {
  royalties: Map<string, RoyaltyEntry>; // Key: `${artist}-${platform}`
  totalRoyalties: Map<string, TotalRoyalties>; // Key: artist
  supportedPlatforms: Set<string>;
  royaltyClaims: Map<number, string>; // claimId -> owner
  totalClaims: number;
  blockHeight: number;
}

// Mock contract implementation
class RoyaltyLedgerMock {
  private state: ContractState = {
    royalties: new Map(),
    totalRoyalties: new Map(),
    supportedPlatforms: new Set(),
    royaltyClaims: new Map(),
    totalClaims: 0,
    blockHeight: 100,
  };

  private ERR_NOT_AUTHORIZED = 100;
  private ERR_INVALID_DATA = 101;
  private ERR_NO_ENTRY = 102;
  private ERR_ALREADY_EXISTS = 103;
  private ERR_INVALID_PLATFORM = 104;
  private ERR_INVALID_ARTIST = 105;
  private ERR_OVERFLOW = 106;

  // Simulate block height increase
  private incrementBlockHeight() {
    this.state.blockHeight += 1;
  }

  storeData(
    caller: string,
    platform: string,
    artist: string,
    streams: number,
    earnings: number
  ): ClarityResponse<boolean> {
    const key = `${artist}-${platform}`;
    if (caller !== ".RoyaltyOracle" && caller !== artist) { // Simulate tx-sender
      return { ok: false, value: this.ERR_NOT_AUTHORIZED };
    }
    if (!this.state.supportedPlatforms.has(platform)) {
      return { ok: false, value: this.ERR_INVALID_PLATFORM };
    }
    if (artist === "SP000000000000000000002Q6VF78") {
      return { ok: false, value: this.ERR_INVALID_ARTIST };
    }
    if (streams <= 0 || earnings <= 0) {
      return { ok: false, value: this.ERR_INVALID_DATA };
    }

    this.incrementBlockHeight();
    const existing = this.state.royalties.get(key);
    if (existing) {
      const newStreams = existing.streams + streams;
      const newEarnings = existing.earnings + earnings;
      if (newStreams > Number.MAX_SAFE_INTEGER) {
        return { ok: false, value: this.ERR_OVERFLOW };
      }
      this.state.royalties.set(key, {
        streams: newStreams,
        earnings: newEarnings,
        lastUpdated: this.state.blockHeight,
        submissionCount: existing.submissionCount + 1,
      });
      this.updateTotals(artist, streams, earnings, false);
    } else {
      this.state.royalties.set(key, {
        streams,
        earnings,
        lastUpdated: this.state.blockHeight,
        submissionCount: 1,
      });
      this.updateTotals(artist, streams, earnings, true);
    }
    return { ok: true, value: true };
  }

  private updateTotals(artist: string, streams: number, earnings: number, newPlatform: boolean) {
    const totals = this.state.totalRoyalties.get(artist) || {
      totalStreams: 0,
      totalEarnings: 0,
      platformCount: 0,
      lastAggregated: 0,
    };
    const newTotalStreams = totals.totalStreams + streams;
    const newTotalEarnings = totals.totalEarnings + earnings;
    const newPlatformCount = newPlatform ? totals.platformCount + 1 : totals.platformCount;
    if (newTotalStreams > Number.MAX_SAFE_INTEGER) {
      throw new Error("Overflow");
    }
    this.state.totalRoyalties.set(artist, {
      totalStreams: newTotalStreams,
      totalEarnings: newTotalEarnings,
      platformCount: newPlatformCount,
      lastAggregated: this.state.blockHeight,
    });
  }

  getRoyalties(artist: string, platform: string): ClarityResponse<RoyaltyEntry | null> {
    const key = `${artist}-${platform}`;
    return { ok: true, value: this.state.royalties.get(key) ?? null };
  }

  getTotalRoyalties(artist: string): ClarityResponse<TotalRoyalties | null> {
    return { ok: true, value: this.state.totalRoyalties.get(artist) ?? null };
  }

  addSupportedPlatform(caller: string, platform: string): ClarityResponse<boolean> {
    if (caller !== ".Governance") {
      return { ok: false, value: this.ERR_NOT_AUTHORIZED };
    }
    if (this.state.supportedPlatforms.has(platform)) {
      return { ok: false, value: this.ERR_ALREADY_EXISTS };
    }
    this.state.supportedPlatforms.add(platform);
    return { ok: true, value: true };
  }

  removeSupportedPlatform(caller: string, platform: string): ClarityResponse<boolean> {
    if (caller !== ".Governance") {
      return { ok: false, value: this.ERR_NOT_AUTHORIZED };
    }
    if (!this.state.supportedPlatforms.has(platform)) {
      return { ok: false, value: this.ERR_NO_ENTRY };
    }
    this.state.supportedPlatforms.delete(platform);
    return { ok: true, value: true };
  }

  isSupportedPlatform(platform: string): ClarityResponse<boolean> {
    return { ok: true, value: this.state.supportedPlatforms.has(platform) };
  }

  issueRoyaltyClaim(caller: string, artist: string): ClarityResponse<number> {
    if (caller !== artist) { // Simulate (asserts! (is-eq tx-sender artist) ...)
      return { ok: false, value: this.ERR_NOT_AUTHORIZED };
    }
    const totals = this.state.totalRoyalties.get(artist);
    if (!totals || totals.totalStreams <= 0) {
      return { ok: false, value: this.ERR_NO_ENTRY };
    }
    const claimId = this.state.totalClaims + 1;
    this.state.totalClaims = claimId;
    this.state.royaltyClaims.set(claimId, artist);
    return { ok: true, value: claimId };
  }

  getClaimOwner(claimId: number): ClarityResponse<string | null> {
    return { ok: true, value: this.state.royaltyClaims.get(claimId) ?? null };
  }

  burnClaim(caller: string, claimId: number): ClarityResponse<boolean> {
    const owner = this.state.royaltyClaims.get(claimId);
    if (!owner || owner !== caller) {
      return { ok: false, value: this.ERR_NOT_AUTHORIZED };
    }
    this.state.royaltyClaims.delete(claimId);
    return { ok: true, value: true };
  }

  getAverageStreams(artist: string, platform: string): ClarityResponse<number> {
    const key = `${artist}-${platform}`;
    const entry = this.state.royalties.get(key);
    if (!entry || entry.submissionCount <= 0) {
      return { ok: false, value: this.ERR_NO_ENTRY };
    }
    return { ok: true, value: Math.floor(entry.streams / entry.submissionCount) };
  }

  resetData(
    caller: string,
    platform: string,
    artist: string,
    streams: number,
    earnings: number
  ): ClarityResponse<boolean> {
    if (caller !== ".DisputeHandler") {
      return { ok: false, value: this.ERR_NOT_AUTHORIZED };
    }
    const key = `${artist}-${platform}`;
    const existing = this.state.royalties.get(key);
    if (!existing) {
      return { ok: false, value: this.ERR_NO_ENTRY };
    }
    this.updateTotals(artist, -(existing.streams - streams), -(existing.earnings - earnings), false);
    this.state.royalties.set(key, {
      ...existing,
      streams,
      earnings,
      lastUpdated: this.state.blockHeight,
    });
    return { ok: true, value: true };
  }
}

// Test setup
const accounts = {
  oracle: ".RoyaltyOracle",
  governance: ".Governance",
  dispute: ".DisputeHandler",
  artist1: "artist1",
  artist2: "artist2",
  invalidArtist: "SP000000000000000000002Q6VF78",
};

describe("RoyaltyLedger Contract", () => {
  let contract: RoyaltyLedgerMock;

  beforeEach(() => {
    contract = new RoyaltyLedgerMock();
  });

  it("should add supported platform by governance", () => {
    const addResult = contract.addSupportedPlatform(accounts.governance, "spotify");
    expect(addResult).toEqual({ ok: true, value: true });
    const isSupported = contract.isSupportedPlatform("spotify");
    expect(isSupported).toEqual({ ok: true, value: true });
  });

  it("should prevent non-governance from adding platform", () => {
    const addResult = contract.addSupportedPlatform(accounts.artist1, "spotify");
    expect(addResult).toEqual({ ok: false, value: 100 });
  });

  it("should store data for supported platform", () => {
    contract.addSupportedPlatform(accounts.governance, "spotify");
    const storeResult = contract.storeData(accounts.oracle, "spotify", accounts.artist1, 1000, 500);
    expect(storeResult).toEqual({ ok: true, value: true });
    const royalties = contract.getRoyalties(accounts.artist1, "spotify");
    expect(royalties).toEqual({
      ok: true,
      value: { streams: 1000, earnings: 500, lastUpdated: 101, submissionCount: 1 },
    });
    const totals = contract.getTotalRoyalties(accounts.artist1);
    expect(totals).toEqual({
      ok: true,
      value: { totalStreams: 1000, totalEarnings: 500, platformCount: 1, lastAggregated: 101 },
    });
  });

  it("should prevent storing data for unsupported platform", () => {
    const storeResult = contract.storeData(accounts.oracle, "unknown", accounts.artist1, 1000, 500);
    expect(storeResult).toEqual({ ok: false, value: 104 });
  });

  it("should aggregate multiple submissions", () => {
    contract.addSupportedPlatform(accounts.governance, "spotify");
    contract.storeData(accounts.oracle, "spotify", accounts.artist1, 1000, 500);
    const storeResult2 = contract.storeData(accounts.oracle, "spotify", accounts.artist1, 2000, 1000);
    expect(storeResult2).toEqual({ ok: true, value: true });
    const royalties = contract.getRoyalties(accounts.artist1, "spotify");
    expect(royalties).toEqual({
      ok: true,
      value: { streams: 3000, earnings: 1500, lastUpdated: 102, submissionCount: 2 },
    });
    const totals = contract.getTotalRoyalties(accounts.artist1);
    expect(totals).toEqual({
      ok: true,
      value: { totalStreams: 3000, totalEarnings: 1500, platformCount: 1, lastAggregated: 102 },
    });
  });

  it("should issue royalty claim to artist with data", () => {
    contract.addSupportedPlatform(accounts.governance, "spotify");
    contract.storeData(accounts.oracle, "spotify", accounts.artist1, 1000, 500);
    const issueResult = contract.issueRoyaltyClaim(accounts.artist1, accounts.artist1);
    expect(issueResult).toEqual({ ok: true, value: 1 });
    const owner = contract.getClaimOwner(1);
    expect(owner).toEqual({ ok: true, value: accounts.artist1 });
  });

  it("should prevent issuing claim without data", () => {
    const issueResult = contract.issueRoyaltyClaim(accounts.artist1, accounts.artist1);
    expect(issueResult).toEqual({ ok: false, value: 102 });
  });

  it("should burn claim by owner", () => {
    contract.addSupportedPlatform(accounts.governance, "spotify");
    contract.storeData(accounts.oracle, "spotify", accounts.artist1, 1000, 500);
    contract.issueRoyaltyClaim(accounts.artist1, accounts.artist1);
    const burnResult = contract.burnClaim(accounts.artist1, 1);
    expect(burnResult).toEqual({ ok: true, value: true });
    const owner = contract.getClaimOwner(1);
    expect(owner).toEqual({ ok: true, value: null });
  });

  it("should calculate average streams", () => {
    contract.addSupportedPlatform(accounts.governance, "spotify");
    contract.storeData(accounts.oracle, "spotify", accounts.artist1, 1000, 500);
    contract.storeData(accounts.oracle, "spotify", accounts.artist1, 2000, 1000);
    const avg = contract.getAverageStreams(accounts.artist1, "spotify");
    expect(avg).toEqual({ ok: true, value: 1500 });
  });

  it("should reset data by dispute handler", () => {
    contract.addSupportedPlatform(accounts.governance, "spotify");
    contract.storeData(accounts.oracle, "spotify", accounts.artist1, 1000, 500);
    const resetResult = contract.resetData(accounts.dispute, "spotify", accounts.artist1, 500, 250);
    expect(resetResult).toEqual({ ok: true, value: true });
    const royalties = contract.getRoyalties(accounts.artist1, "spotify");
    expect(royalties).toEqual({
      ok: true,
      value: { streams: 500, earnings: 250, lastUpdated: 101, submissionCount: 1 },
    });
    const totals = contract.getTotalRoyalties(accounts.artist1);
    expect(totals).toEqual({
      ok: true,
      value: { totalStreams: 500, totalEarnings: 250, platformCount: 1, lastAggregated: 101 },
    });
  });
});