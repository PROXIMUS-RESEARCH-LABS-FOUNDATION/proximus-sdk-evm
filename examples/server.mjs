// Run on your backend with real validated inputs. No signing or charging occurs.
import { createEvmClient, requireAllow } from "@proximuslabs/sdk-evm";

const client = createEvmClient({
  apiKey: process.env.PROXIMUS_API_KEY,
  baseUrl: process.env.PROXIMUS_BASE_URL,
});
const review = await client.reviewTransaction({
  requestId: "evm_order_123_review_1",
  origin: "https://wallet.example",
  chainId: "1",
  transaction: {
    from: process.env.SENDER_ADDRESS,
    to: process.env.RECIPIENT_ADDRESS,
    value: "0x2386f26fc10000",
  },
});
requireAllow(review); // Throws on challenge/block. Errors also pause execution.
console.log(review.verdict);
