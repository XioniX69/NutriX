// tgId comes from verified Telegram launch data. Never use a username or a form value.
export function createPlategaRequest(env, { tgId, txId, amountRub, isYearly, returnUrl }) {
    if (!Number.isSafeInteger(tgId) || tgId <= 0) throw new TypeError("Invalid Telegram ID");
    if (!Number.isSafeInteger(amountRub) || amountRub <= 0 || !txId) throw new TypeError("Invalid order");
    if (!env.PLATEGA_MERCHANT_ID || !env.PLATEGA_SECRET) throw new Error("Platega unavailable");
    return new Request("https://app.platega.io/transaction/process", {
        method: "POST",
        redirect: "error",
        headers: {
            "Content-Type": "application/json",
            "X-MerchantId": env.PLATEGA_MERCHANT_ID,
            "X-Secret": env.PLATEGA_SECRET
        },
        body: JSON.stringify({
            paymentMethod: 2,
            paymentDetails: { amount: amountRub, currency: "RUB" },
            description: isYearly ? "NutriX PRO (365 дней)" : "NutriX PRO (30 дней)",
            return: returnUrl, failedUrl: returnUrl, payload: txId,
            metadata: { user_email: String(tgId) + "@telegram.org" }
        })
    });
}
