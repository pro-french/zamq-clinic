import {
  CollectionStatus,
  MobileMoneyProviderCode,
  normalizeZambiaMsisdn,
  PaymentInitRequest,
  PaymentInitResponse,
  PaymentWebhookProvider
} from "./payment-provider.interface";
import {
  parseSimulatedWebhook,
  verifySimulatedWebhook
} from "./simulated.adapter";

export interface AirtelAdapterConfig {
  mode: "simulated" | "live";
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  country: string;
  currency: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export class AirtelMoneyAdapter implements PaymentWebhookProvider {
  readonly code: MobileMoneyProviderCode = "AIRTEL_MONEY";
  private cachedToken: { token: string; expiresAt: number } | null = null;

  constructor(private readonly cfg: AirtelAdapterConfig) {}

  private async getAccessToken(): Promise<string> {
    if (this.cachedToken && Date.now() < this.cachedToken.expiresAt) {
      return this.cachedToken.token;
    }
    if (!this.cfg.baseUrl || !this.cfg.clientId || !this.cfg.clientSecret) {
      throw new Error("Airtel live mode requires AIRTEL_MONEY_BASE_URL, AIRTEL_MONEY_CLIENT_ID and AIRTEL_MONEY_CLIENT_SECRET");
    }

    const response = await fetch(`${this.cfg.baseUrl.replace(/\/+$/, "")}/auth/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: this.cfg.clientId,
        client_secret: this.cfg.clientSecret,
        grant_type: "client_credentials"
      })
    });
    if (!response.ok) {
      throw new Error(`Airtel OAuth token request failed (${response.status})`);
    }

    const body: unknown = await response.json();
    if (!isRecord(body) || typeof body.access_token !== "string" || body.access_token.length === 0) {
      throw new Error("Airtel OAuth response did not contain an access token");
    }
    const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 300;
    const ttlMs = (expiresIn - 30) * 1000;
    this.cachedToken = {
      token: body.access_token,
      expiresAt: Date.now() + Math.max(ttlMs, 10_000)
    };
    return this.cachedToken.token;
  }

  async initiateCollection(req: PaymentInitRequest): Promise<PaymentInitResponse> {
    const msisdn = normalizeZambiaMsisdn(req.phoneNumber);
    const localSubscriber = msisdn.replace(/^260/, "");

    if (this.cfg.mode === "simulated") {
      return {
        provider: this.code,
        providerRef: `airtel-sim-${req.idempotencyKey}`,
        status: "PENDING",
        rawResponse: { simulated: true, subscriber: localSubscriber, amount: req.amountZmw }
      };
    }

    const token = await this.getAccessToken();
    const response = await fetch(`${this.cfg.baseUrl.replace(/\/+$/, "")}/merchant/v1/payments/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "X-Country": this.cfg.country,
        "X-Currency": this.cfg.currency
      },
      body: JSON.stringify({
        reference: req.reference,
        subscriber: {
          country: this.cfg.country,
          currency: this.cfg.currency,
          msisdn: localSubscriber
        },
        transaction: {
          amount: req.amountZmw,
          country: this.cfg.country,
          currency: this.cfg.currency,
          id: req.idempotencyKey
        }
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Airtel collection failed (${response.status}): ${errorText}`);
    }

    const data: unknown = await response.json();
    const dataObject = isRecord(data) && isRecord(data.data) ? data.data : null;
    const transaction = dataObject && isRecord(dataObject.transaction) ? dataObject.transaction : null;
    const providerRef = transaction && typeof transaction.id === "string"
      ? transaction.id
      : req.idempotencyKey;

    return {
      provider: this.code,
      providerRef,
      status: "PENDING",
      rawResponse: data
    };
  }

  async verifyTransaction(providerRef: string): Promise<CollectionStatus> {
    if (this.cfg.mode === "simulated") return "SUCCESSFUL";

    const token = await this.getAccessToken();
    const response = await fetch(
      `${this.cfg.baseUrl.replace(/\/+$/, "")}/standard/v1/payments/${encodeURIComponent(providerRef)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Country": this.cfg.country,
          "X-Currency": this.cfg.currency
        }
      }
    );
    if (!response.ok) {
      throw new Error(`Airtel verifyTransaction failed (${response.status})`);
    }

    const data: unknown = await response.json();
    const dataObject = isRecord(data) && isRecord(data.data) ? data.data : null;
    const transaction = dataObject && isRecord(dataObject.transaction) ? dataObject.transaction : null;
    const status = transaction && typeof transaction.status === "string"
      ? transaction.status.toUpperCase()
      : "";
    if (status === "TS" || status === "SUCCESSFUL" || status === "SUCCESS") return "SUCCESSFUL";
    if (status === "TF" || status === "FAILED" || status === "EXPIRED") return "FAILED";
    return "PENDING";
  }

  verifyWebhook(rawBody: Buffer, signature: string): boolean {
    return this.cfg.mode === "simulated" && verifySimulatedWebhook(rawBody, signature);
  }

  parseWebhook(rawBody: Buffer) {
    return parseSimulatedWebhook(rawBody);
  }
}
