import { env } from "../config/env";
import { AirtelMoneyAdapter } from "./airtel.adapter";
import { MtnMomoAdapter } from "./mtn.adapter";
import {
  MobileMoneyProviderCode,
  PaymentWebhookProvider
} from "./payment-provider.interface";
import { ZamtelKwachaAdapter } from "./zamtel.adapter";

function gatewayBaseUrl(configuredUrl: string | undefined, sandboxUrl: string): string {
  if (env.PAYMENT_MODE === "production") return configuredUrl ?? "";
  return configuredUrl || sandboxUrl;
}

export function createPaymentProviders(
  mode: "simulated" | "live"
): Record<MobileMoneyProviderCode, PaymentWebhookProvider> {
  return {
    MTN_MOMO: new MtnMomoAdapter({
      mode,
      baseUrl: gatewayBaseUrl(env.MTN_MOMO_BASE_URL, "https://sandbox.momodeveloper.mtn.com"),
      subscriptionKey: env.MTN_MOMO_COLLECTION_SUB_KEY ?? "",
      targetEnvironment: env.MTN_MOMO_TARGET_ENV,
      callbackUrl: env.PAYMENT_WEBHOOK_URL
    }),
    AIRTEL_MONEY: new AirtelMoneyAdapter({
      mode,
      baseUrl: gatewayBaseUrl(env.AIRTEL_MONEY_BASE_URL, "https://openapiuat.airtel.africa"),
      clientId: env.AIRTEL_MONEY_CLIENT_ID ?? "",
      clientSecret: env.AIRTEL_MONEY_CLIENT_SECRET ?? "",
      country: env.AIRTEL_MONEY_COUNTRY,
      currency: "ZMW"
    }),
    ZAMTEL_KWACHA: new ZamtelKwachaAdapter({
      mode,
      baseUrl: gatewayBaseUrl(env.ZAMTEL_KWACHA_BASE_URL, "https://api.zamtel.co.zm/momo/v1"),
      merchantId: env.ZAMTEL_KWACHA_MERCHANT_ID ?? "",
      apiKey: env.ZAMTEL_KWACHA_API_KEY ?? "",
      callbackUrl: env.PAYMENT_WEBHOOK_URL
    })
  };
}
