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
  simulatedStatus,
  verifySimulatedWebhook
} from "./simulated.adapter";

export interface MtnAdapterConfig {
  mode: "simulated" | "live";
  baseUrl: string;
  subscriptionKey: string;
  targetEnvironment: string;
  callbackUrl?: string;
}

export class MtnMomoAdapter implements PaymentWebhookProvider {
  readonly code: MobileMoneyProviderCode = "MTN_MOMO";

  constructor(private readonly cfg: MtnAdapterConfig) {}

  async initiateCollection(req: PaymentInitRequest): Promise<PaymentInitResponse> {
    const msisdn = normalizeZambiaMsisdn(req.phoneNumber);

    if (this.cfg.mode === "simulated") {
      return {
        provider: this.code,
        providerRef: `mtn-sim-${req.idempotencyKey}`,
        status: "PENDING",
        rawResponse: { simulated: true, partyId: msisdn, amount: req.amountZmw }
      };
    }

    this.assertLiveConfig();
    const referenceId = req.idempotencyKey;
    const url = `${this.cfg.baseUrl.replace(/\/+$/, "")}/collection/v1_0/requesttopay`;
    const callbackUrl = req.callbackUrl ?? this.cfg.callbackUrl;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Reference-Id": referenceId,
        "X-Target-Environment": this.cfg.targetEnvironment,
        "Ocp-Apim-Subscription-Key": this.cfg.subscriptionKey,
        ...(callbackUrl ? { "X-Callback-Url": callbackUrl } : {})
      },
      body: JSON.stringify({
        amount: req.amountZmw.toFixed(2),
        currency: req.currency ?? "ZMW",
        externalId: req.reference,
        payer: { partyIdType: "MSISDN", partyId: msisdn },
        payerMessage: `Clinic fee (${req.reference})`,
        payeeNote: `ZamQ-Clinic ${req.reference}`
      })
    });

    if (response.status === 202 || response.ok) {
      return { provider: this.code, providerRef: referenceId, status: "PENDING" };
    }
    const errorText = await response.text();
    throw new Error(`MTN MoMo initiateCollection failed (${response.status}): ${errorText}`);
  }

  async verifyTransaction(providerRef: string): Promise<CollectionStatus> {
    if (this.cfg.mode === "simulated") return "SUCCESSFUL";
    this.assertLiveConfig();

    const url = `${this.cfg.baseUrl.replace(/\/+$/, "")}/collection/v1_0/requesttopay/${encodeURIComponent(providerRef)}`;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "X-Target-Environment": this.cfg.targetEnvironment,
        "Ocp-Apim-Subscription-Key": this.cfg.subscriptionKey
      }
    });
    if (!response.ok) {
      throw new Error(`MTN MoMo verifyTransaction failed (${response.status})`);
    }

    const data: unknown = await response.json();
    const status = typeof data === "object" && data !== null && "status" in data &&
      typeof data.status === "string" ? data.status.toUpperCase() : "";
    switch (status) {
      case "SUCCESSFUL":
        return "SUCCESSFUL";
      case "FAILED":
      case "REJECTED":
      case "TIMEOUT":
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
    if (!this.cfg.baseUrl || !this.cfg.subscriptionKey) {
      throw new Error("MTN MoMo live mode requires MTN_MOMO_BASE_URL and MTN_MOMO_SUBSCRIPTION_KEY");
    }
  }
}
