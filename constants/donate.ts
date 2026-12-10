// Donation routes, mirrored from the live downloads page (copticdictionry.neocities.org/downloads).
// Keep these values in sync with the site's donate panel.
export const DONATE = {
  instapayUrl: "https://ipn.eg/S/ebramtelda/instapay/4NHiYo",
  instapayAddress: "ebramtelda@instapay",
  kofiUrl: "https://ko-fi.com/coptic_dictionary/tip",
  accountName: "Abram Merzik fangary Khalil",
  cards: [
    {
      cur: "USD" as const,
      fields: [
        { key: "accountNumber", value: "213669706217" },
        { key: "bank", value: "Lead" },
        { key: "achRouting", value: "101019644" },
        { key: "wireRouting", value: "101019644" },
        { key: "accountType", value: "Checking" },
        { key: "bankAddress", value: "1801 Main St., Kansas City, MO 64108" },
      ],
    },
    {
      cur: "GBP" as const,
      fields: [
        { key: "accountNumber", value: "69450916" },
        { key: "bank", value: "Clear Junction Limited" },
        { key: "sortCode", value: "04-13-07" },
        { key: "bankAddress", value: "4th Floor Imperial House, 15 Kingsway, London, United Kingdom, WC2B 6UN" },
      ],
    },
    {
      cur: "EUR" as const,
      fields: [
        { key: "accountNumber", value: "69450916" },
        { key: "bank", value: "Clear Junction Limited" },
        { key: "sortCode", value: "04-13-07" },
        { key: "swift", value: "CLJUGB21XXX" },
        { key: "iban", value: "GB55CLJU04130769450916" },
        { key: "bankAddress", value: "4th Floor Imperial House, 15 Kingsway, London, United Kingdom, WC2B 6UN" },
      ],
    },
  ],
};
