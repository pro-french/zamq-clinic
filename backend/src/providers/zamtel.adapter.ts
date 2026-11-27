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

export interface ZamtelAdapterConfig {
  mode: "simulated" | "live";
  baseUrl: string;
  merchantId: string;
  apiKey: string;
  callbackUrl?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export class ZamtelKwachaAdapter implements PaymentWebhookProvider {
  readonly code: MobileMoneyProviderCode = "ZAMTEL_KWACHA";

  constructor(private readonly cfg: ZamtelAdapterConfig) {}

  async initiateCollection(req: PaymentInitRequest): Promise<PaymentInitResponse> {
    const msisdn = normalizeZambiaMsisdn(req.phoneNumber);

    if (this.cfg.mode === "simulated") {
      return {
        provider: this.code,
        providerRef: `zamtel-sim-${req.idempotencyKey}`,
        status: "PENDING",
        rawResponse: { simulated: true, msisdn, amount: req.amountZmw }
      };
    }

    this.assertLiveConfig();
    const response = await fetch(`${this.cfg.baseUrl.replace(/\/+$/, "")}/collections/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Merchant-Id": this.cfg.merchantId,
        Authorization: `Bearer ${this.cfg.apiKey}`
      },
      body: JSON.stringify({
        conversationId: req.idempotencyKey,
        reference: req.reference,
        msisdn,
        amount: req.amountZmw,
        currency: req.currency ?? "ZMW",
        callbackUrl: req.callbackUrl ?? this.cfg.callbackUrl
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Zamtel Kwacha initiateCollection failed (${response.status}): ${errorText}`);
    }

    const data: unknown = await response.json();
    const providerRef = isRecord(data) && typeof data.providerRef === "string"
      ? data.providerRef
      : isRecord(data) && typeof data.transactionId === "string"
        ? data.transactionId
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
    this.assertLiveConfig();

    const response = await fetch(
      `${this.cfg.baseUrl.replace(/\/+$/, "")}/collections/status/${encodeURIComponent(providerRef)}`,
      {
        method: "GET",
        headers: {
          "X-Merchant-Id": this.cfg.merchantId,
          Authorization: `Bearer ${this.cfg.apiKey}`
        }
      }
    );
    if (!response.ok) {
      throw new Error(`Zamtel Kwacha verifyTransaction failed (${response.status})`);
    }

    const data: unknown = await response.json();
    const status = isRecord(data) && typeof data.status === "string" ? data.status.toUpperCase() : "";
    switch (status) {
      case "SUCCESS":
      case "SUCCESSFUL":
      case "COMPLETED":
        return "SUCCESSFUL";
      case "FAILED":
      case "CANCELLED":
      case "EXPIRED":
        return "FAILED";
      default:
        return "PENDING";
    }
  }

  verifyWebhook(rawBody: Buffer, signature: string): boolean {
    return this.cfg.mode === "simulated" && verifySimulatedWebhook(rawBody, signature);
  }

  parseWebhook(rawBody: Buffer) {
    return parseSimulatedWebhook(rawBody);
  }

  private assertLiveConfig(): void {
    if (!this.cfg.baseUrl || !this.cfg.merchantId || !this.cfg.apiKey) {
      throw new Error("Zamtel live mode requires ZAMTEL_KWACHA_BASE_URL, ZAMTEL_KWACHA_MERCHANT_ID and ZAMTEL_KWACHA_API_KEY");
    }
  }
}
