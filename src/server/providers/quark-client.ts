import { createHash } from "node:crypto";
import { ProviderError } from "./types";

// Quark Drive TV-client protocol (QR-code login). UNOFFICIAL: it speaks the
// private API of Quark's Android TV app, with the client id / signing key that
// app ships with, and exchanges the authorisation code through a third-party
// relay (QUARK_TOKEN_API). Written from the observable protocol flow; no code
// is copied from OpenList. Owner decision: see docs/provider-contract.md.
//
// Framework-agnostic (no server-only, no DB): `fetch` is injectable for tests.

const API = "https://open-api-drive.quark.cn";
const CLIENT_ID = "d3194e61504e493eb6222857bccfed94";
const SIGN_KEY = "kw2dvtd7p4t3pjl2d9ed9yc8yej8kw2d";
const APP_VER = "1.8.2.2";
const CHANNEL = "GENERAL";
const DEFAULT_TOKEN_API = "http://api.extscreen.com/quarkdrive";
const USER_AGENT =
  "Mozilla/5.0 (Linux; U; Android 13; zh-cn; M2004J7AC Build/UKQ1.231108.001) AppleWebKit/533.1 (KHTML, like Gecko) Mobile Safari/533.1";

const DEVICE = {
  device_brand: "Xiaomi",
  platform: "tv",
  device_name: "M2004J7AC",
  device_model: "M2004J7AC",
  build_device: "M2004J7AC",
  build_product: "M2004J7AC",
  device_gpu: "Adreno (TM) 550",
  activity_rect: "{}",
};

// Among HLS variants, best default first (super = 1080p-class).
const HLS_ORDER = ["super", "high", "normal", "2k", "low", "4k"];

const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export const newDeviceId = () => md5(String(Date.now()) + Math.random());

export type QuarkTokens = { accessToken: string; refreshToken: string };

export type QuarkEntry = {
  fid: string;
  name: string;
  isDir: boolean;
  /** 1 = video in Quark's category scheme. */
  category: number;
  size: number;
  updatedAt: Date;
};

export type QuarkClientOptions = {
  deviceId: string;
  refreshToken?: string;
  fetchImpl?: typeof fetch;
  /** Called whenever the refresh token rotates, so the caller can persist it. */
  onRefreshToken?: (refreshToken: string) => void | Promise<void>;
  tokenApi?: string;
};

type Envelope = {
  status?: number;
  errno?: number;
  error_info?: string;
  data?: Record<string, unknown>;
  qr_data?: string;
  query_token?: string;
  code?: string;
};

export class QuarkClient {
  private accessToken = "";
  private refreshToken: string;
  private readonly doFetch: typeof fetch;
  private readonly tokenApi: string;

  constructor(private readonly opts: QuarkClientOptions) {
    this.refreshToken = opts.refreshToken ?? "";
    this.doFetch = opts.fetchImpl ?? fetch;
    this.tokenApi = (opts.tokenApi ?? process.env.QUARK_TOKEN_API ?? DEFAULT_TOKEN_API).replace(/\/+$/, "");
  }

  private common() {
    const ts = String(Date.now());
    return { ts, reqId: md5(this.opts.deviceId + ts) };
  }

  private async call(path: string, params: Record<string, string>, retried = false): Promise<Envelope> {
    const { ts, reqId } = this.common();
    const url = new URL(API + path);
    const query: Record<string, string> = {
      req_id: reqId,
      access_token: this.accessToken,
      app_ver: APP_VER,
      device_id: this.opts.deviceId,
      channel: CHANNEL,
      ...DEVICE,
      ...params,
    };
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    let res: Response;
    try {
      res = await this.doFetch(url, {
        headers: {
          Accept: "application/json, text/plain, */*",
          "User-Agent": USER_AGENT,
          "x-pan-tm": ts,
          "x-pan-token": sha256(`GET&${path}&${ts}&${SIGN_KEY}`),
          "x-pan-client-id": CLIENT_ID,
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new ProviderError(`Quark request failed: ${(err as Error).message}`, "UPSTREAM");
    }
    const body = (await res.json().catch(() => ({}))) as Envelope;
    const info = (body.error_info ?? "").toLowerCase();
    const tokenInvalid =
      (body.status === -1 && (body.errno === 10001 || body.errno === 11001)) || info.includes("access token");
    if (tokenInvalid && !retried && this.refreshToken) {
      await this.refresh();
      return this.call(path, params, true);
    }
    if (tokenInvalid) throw new ProviderError("Quark login expired; scan the QR code again", "AUTH");
    if ((body.status ?? 0) >= 400 || (body.errno ?? 0) !== 0) {
      throw new ProviderError(body.error_info || `Quark error ${body.errno ?? res.status}`, "UPSTREAM");
    }
    return body;
  }

  // ---- login ---------------------------------------------------------------

  /** Step 1: a QR code (base64 image) for the Quark app to scan. */
  async beginLogin(): Promise<{ qrData: string; queryToken: string }> {
    const body = await this.call("/oauth/authorize", {
      auth_type: "code",
      client_id: CLIENT_ID,
      scope: "netdisk",
      qrcode: "1",
      qr_width: "460",
      qr_height: "460",
    });
    if (!body.qr_data || !body.query_token) throw new ProviderError("Quark did not return a QR code", "UPSTREAM");
    return { qrData: body.qr_data, queryToken: body.query_token };
  }

  /** Step 2: the authorisation code once the user confirmed in the app; null while waiting. */
  async pollLogin(queryToken: string): Promise<string | null> {
    try {
      const body = await this.call("/oauth/code", { client_id: CLIENT_ID, scope: "netdisk", query_token: queryToken });
      return body.code || null;
    } catch (err) {
      // Not scanned / not confirmed yet is reported as an error by the API.
      if (err instanceof ProviderError && err.code === "UPSTREAM") return null;
      throw err;
    }
  }

  /** Step 3: exchange the code (or refresh) through the token relay. */
  private async token(grant: { code: string } | { refresh_token: string }): Promise<QuarkTokens> {
    const { reqId } = this.common();
    let res: Response;
    try {
      res = await this.doFetch(`${this.tokenApi}/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          req_id: reqId,
          app_ver: APP_VER,
          device_id: this.opts.deviceId,
          channel: CHANNEL,
          ...DEVICE,
          ...grant,
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new ProviderError(`Quark token request failed: ${(err as Error).message}`, "UPSTREAM");
    }
    const body = (await res.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: { access_token?: string; refresh_token?: string };
    };
    if (body.code !== 200 || !body.data?.refresh_token || !body.data.access_token) {
      throw new ProviderError(body.message || "Quark token exchange failed", "AUTH");
    }
    this.accessToken = body.data.access_token;
    this.refreshToken = body.data.refresh_token;
    await this.opts.onRefreshToken?.(this.refreshToken);
    return { accessToken: this.accessToken, refreshToken: this.refreshToken };
  }

  exchangeCode(code: string) {
    return this.token({ code });
  }

  private async refresh() {
    if (!this.refreshToken) throw new ProviderError("Quark is not logged in", "AUTH");
    await this.token({ refresh_token: this.refreshToken });
  }

  // ---- drive ---------------------------------------------------------------

  async userInfo(): Promise<void> {
    if (!this.accessToken) await this.refresh();
    await this.call("/user", { method: "user_info" });
  }

  async list(parentFid: string, pageIndex: number, pageSize: number) {
    if (!this.accessToken) await this.refresh();
    const body = await this.call("/file", {
      method: "list",
      parent_fid: parentFid,
      order_by: "1",
      desc: "0",
      category: "",
      source: "",
      ex_source: "",
      list_all: "0",
      page_size: String(pageSize),
      page_index: String(pageIndex),
    });
    const data = (body.data ?? {}) as { total_count?: number; files?: Record<string, unknown>[] };
    const entries: QuarkEntry[] = (data.files ?? []).map((f) => ({
      fid: String(f.fid),
      name: String(f.filename ?? ""),
      isDir: f.isdir === 1,
      category: Number(f.category ?? 0),
      size: Number(f.size ?? 0),
      updatedAt: new Date(Number(f.updated_at ?? 0)),
    }));
    const total = Number(data.total_count ?? 0);
    return { entries, hasMore: (pageIndex + 1) * pageSize < total };
  }

  /** Browser-playable stream (transcoded), falling back to the original file. */
  async playbackUrl(fid: string): Promise<{ url: string; transcoded: boolean }> {
    if (!this.accessToken) await this.refresh();
    const common = { group_by: "source", fid, resolution: "low,normal,high,super,2k,4k", support: "dolby_vision" };
    try {
      const body = await this.call("/file", { method: "streaming", ...common });
      const infos =
        ((body.data ?? {}) as { video_info?: { url?: string; resolution?: string; format?: string }[] }).video_info ??
        [];
      // Only the 4K variant is a progressive mp4 a <video> can play directly; the others are HLS
      // playlists. Prefer mp4, then the highest-quality HLS variant that is not 4K-sized.
      const kind = (v: { format?: string }) => (v.format === "mp4" ? 0 : 1);
      const rank = (r?: string) => {
        const i = HLS_ORDER.indexOf(r ?? "");
        return i === -1 ? HLS_ORDER.length : i;
      };
      const hit = infos
        .filter((v) => v.url)
        .sort((a, b) => kind(a) - kind(b) || rank(a.resolution) - rank(b.resolution))[0];
      if (hit?.url) return { url: hit.url, transcoded: true };
    } catch (err) {
      if (err instanceof ProviderError && err.code === "AUTH") throw err;
    }
    const body = await this.call("/file", { method: "download", ...common });
    const url = ((body.data ?? {}) as { download_url?: string }).download_url;
    if (!url) throw new ProviderError("Quark returned no playable link", "UPSTREAM");
    return { url, transcoded: false };
  }
}
