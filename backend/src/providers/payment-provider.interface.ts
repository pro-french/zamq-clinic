export type MobileMoneyProviderCode = "MTN_MOMO" | "AIRTEL_MONEY" | "ZAMTEL_KWACHA";
export type CollectionStatus = "PENDING" | "SUCCESSFUL" | "FAILED";

export interface PaymentInitRequest {
  idempotencyKey: string;
  phoneNumber: string;
  amountZmw: number;
  currency?: "ZMW" | "EUR";
  reference: string;
  callbackUrl?: string;
}

export interface PaymentInitResponse {
  provider: MobileMoneyProviderCode;
  providerRef: string;
  status: CollectionStatus;
  rawResponse?: unknown;
}

export interface PaymentProvider {
  readonly code: MobileMoneyProviderCode;
  initiateCollection(request: PaymentInitRequest): Promise<PaymentInitResponse>;
  verifyTransaction(providerRef: string): Promise<CollectionStatus>;
}

export interface PaymentWebhook {
  providerRef: string;
  status: CollectionStatus;
  eventId: string;
}

export interface PaymentWebhookProvider extends PaymentProvider {
  verifyWebhook(rawBody: Buffer, signature: string): boolean;
  parseWebhook(rawBody: Buffer): PaymentWebhook;
}

export function normalizeZambiaMsisdn(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, "");
  if (digits.startsWith("260") && digits.length === 12) {
    return digits;
  }
  if (digits.startsWith("0") && digits.length === 10) {
    return `260${digits.slice(1)}`;
  }
  if (digits.length === 9) {
    return `260${digits}`;
  }
  throw new Error(`Invalid Zambian phone number format: ${rawPhone}`);
}
