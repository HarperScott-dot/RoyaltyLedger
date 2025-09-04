// RoyaltyOracle.test.ts
import { describe, expect, it, beforeEach } from "vitest";

// Interfaces
interface ClarityResponse<T> {
  ok: boolean;
  value: T | number;
}

interface OracleInfo {
  pubkey: Uint8Array;
  active: boolean;
}

interface Submission {
  timestamp: number;
  hash: Uint8Array;
}

interface ContractState {
  authorizedOracles: Map<string, OracleInfo>;
  lastSubmissions: Map<string, Submission>; // Key: `${oracle}-${platform}`
  submissionCooldown: number;
  lastGlobalSubmission: number;
  blockHeight: number;
}

// Mock
class RoyaltyOracleMock {
  private state: ContractState = {
    authorizedOracles: new Map(),
    lastSubmissions: new Map(),
    submissionCooldown: 10,
    lastGlobalSubmission: 0,
    blockHeight: 100,
  };

  private ERR_INVALID_SUBMITTER = 200;
  private ERR_INVALID_DATA = 201;
  private ERR_RATE_LIMIT = 202;
  private ERR_INVALID_SIGNATURE = 203;
  private ERR_ALREADY_SUBMITTED = 204;
  private ERR_INVALID_PLATFORM = 205;

  private incrementBlockHeight() {
    this.state.blockHeight += 1;
  }

  // Mock secp256k1-recover always returns ok for valid pubkey
  private mockRecover(messageHash: Uint8Array, signature: Uint8Array, pubkey: Uint8Array): boolean {
    return true; // Assume valid for tests
  }

  submitRoyaltyData(
    caller: string,
    platform: string,
    artist: string,
    streams: number,
    earnings: number,
    signature: Uint8Array,
    messageHash: Uint8Array
  ): ClarityResponse<boolean> {
    const oracleInfo = this.state.authorizedOracles.get(caller);
    if (!oracleInfo || !oracleInfo.active) {
      return { ok: false, value: this.ERR_INVALID_SUBMITTER };
    }
    if (streams <= 0 || earnings <= 0) {
      return { ok: false, value: this.ERR_INVALID_DATA };
    }
    const key = `${caller}-${platform}`;
    const lastSub = this.state.lastSubmissions.get(key);
    if (lastSub && this.state.blockHeight - lastSub.timestamp < this.state.submissionCooldown) {
      return { ok: false, value: this.ERR_RATE_LIMIT };
    }
    if (!this.mockRecover(messageHash, signature, oracleInfo.pubkey)) {
      return { ok: false, value: this.ERR_INVALID_SIGNATURE };
    }
    if (lastSub && lastSub.hash === messageHash) {
      return { ok: false, value: this.ERR_ALREADY_SUBMITTED };
    }

    // Simulate ledger call success
    this.incrementBlockHeight();
    this.state.lastSubmissions.set(key, { timestamp: this.state.blockHeight, hash: messageHash });
    this.state.lastGlobalSubmission = this.state.blockHeight;
    return { ok: true, value: true };
  }

  authorizeOracle(caller: string, oracle: string, pubkey: Uint8Array): ClarityResponse<boolean> {
    if (caller !== ".Governance") {
      return { ok: false, value: this.ERR_INVALID_SUBMITTER };
    }
    if (this.state.authorizedOracles.has(oracle)) {
      return { ok: false, value: 103 }; // ERR_ALREADY_EXISTS from ledger, but reuse
    }
    this.state.authorizedOracles.set(oracle, { pubkey, active: true });
    return { ok: true, value: true };
  }

  deactivateOracle(caller: string, oracle: string): ClarityResponse<boolean> {
    if (caller !== ".Governance") {
      return { ok: false, value: this.ERR_INVALID_SUBMITTER };
    }
    const info = this.state.authorizedOracles.get(oracle);
    if (!info) {
      return { ok: false, value: 102 }; // ERR_NO_ENTRY
    }
    this.state.authorizedOracles.set(oracle, { ...info, active: false });
    return { ok: true, value: true };
  }

  updateCooldown(caller: string, newCooldown: number): ClarityResponse<boolean> {
    if (caller !== ".Governance") {
      return { ok: false, value: this.ERR_INVALID_SUBMITTER };
    }
    if (newCooldown <= 0) {
      return { ok: false, value: this.ERR_INVALID_DATA };
    }
    this.state.submissionCooldown = newCooldown;
    return { ok: true, value: true };
  }

  getOracleInfo(oracle: string): ClarityResponse<OracleInfo | null> {
    return { ok: true, value: this.state.authorizedOracles.get(oracle) ?? null };
  }

  getLastSubmission(oracle: string, platform: string): ClarityResponse<Submission | null> {
    const key = `${oracle}-${platform}`;
    return { ok: true, value: this.state.lastSubmissions.get(key) ?? null };
  }

  getLastGlobalSubmission(): ClarityResponse<number> {
    return { ok: true, value: this.state.lastGlobalSubmission };
  }

  revokeOracle(caller: string, oracle: string): ClarityResponse<boolean> {
    if (caller !== ".Governance") {
      return { ok: false, value: this.ERR_INVALID_SUBMITTER };
    }
    this.state.authorizedOracles.delete(oracle);
    return { ok: true, value: true };
  }
}

// Test setup
const accounts = {
  governance: ".Governance",
  oracle1: "oracle1",
  artist1: "artist1",
};
const mockPubkey = new Uint8Array(33);
const mockSig = new Uint8Array(65);
const mockHash = new Uint8Array(32);

describe("RoyaltyOracle Contract", () => {
  let contract: RoyaltyOracleMock;

  beforeEach(() => {
    contract = new RoyaltyOracleMock();
  });

  it("should authorize oracle by governance", () => {
    const authResult = contract.authorizeOracle(accounts.governance, accounts.oracle1, mockPubkey);
    expect(authResult).toEqual({ ok: true, value: true });
    const info = contract.getOracleInfo(accounts.oracle1);
    expect(info).toEqual({ ok: true, value: { pubkey: mockPubkey, active: true } });
  });

  it("should prevent non-governance from authorizing", () => {
    const authResult = contract.authorizeOracle(accounts.oracle1, accounts.oracle1, mockPubkey);
    expect(authResult).toEqual({ ok: false, value: 200 });
  });

  it("should submit data with valid signature", () => {
    contract.authorizeOracle(accounts.governance, accounts.oracle1, mockPubkey);
    const submitResult = contract.submitRoyaltyData(
      accounts.oracle1,
      "spotify",
      accounts.artist1,
      1000,
      500,
      mockSig,
      mockHash
    );
    expect(submitResult).toEqual({ ok: true, value: true });
    const lastSub = contract.getLastSubmission(accounts.oracle1, "spotify");
    expect(lastSub).toEqual({
      ok: true,
      value: { timestamp: 101, hash: mockHash },
    });
    const global = contract.getLastGlobalSubmission();
    expect(global).toEqual({ ok: true, value: 101 });
  });

  it("should enforce rate limit", () => {
    contract.authorizeOracle(accounts.governance, accounts.oracle1, mockPubkey);
    contract.submitRoyaltyData(accounts.oracle1, "spotify", accounts.artist1, 1000, 500, mockSig, mockHash);
    const submit2 = contract.submitRoyaltyData(accounts.oracle1, "spotify", accounts.artist1, 2000, 1000, mockSig, new Uint8Array(32)); // different hash
    expect(submit2).toEqual({ ok: false, value: 202 });
  });

  it("should deactivate oracle", () => {
    contract.authorizeOracle(accounts.governance, accounts.oracle1, mockPubkey);
    const deactResult = contract.deactivateOracle(accounts.governance, accounts.oracle1);
    expect(deactResult).toEqual({ ok: true, value: true });
    const info = contract.getOracleInfo(accounts.oracle1);
    expect(info).toEqual({ ok: true, value: { pubkey: mockPubkey, active: false } });
  });

  it("should update cooldown", () => {
    const updateResult = contract.updateCooldown(accounts.governance, 20);
    expect(updateResult).toEqual({ ok: true, value: true });
    // Verify internally
    expect(contract["state"].submissionCooldown).toBe(20);
  });

  it("should revoke oracle", () => {
    contract.authorizeOracle(accounts.governance, accounts.oracle1, mockPubkey);
    const revokeResult = contract.revokeOracle(accounts.governance, accounts.oracle1);
    expect(revokeResult).toEqual({ ok: true, value: true });
    const info = contract.getOracleInfo(accounts.oracle1);
    expect(info).toEqual({ ok: true, value: null });
  });
});