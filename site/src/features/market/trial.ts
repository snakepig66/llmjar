import { copy } from '@/copy'
import {
  postPlaygroundChat,
  type PlaygroundMessage,
} from '@/features/playground/api'

export type TrialMessage = PlaygroundMessage

/**
 * One-shot playground call (POST /pg/chat/completions). The route is served
 * outside /api and authenticates with the browser session (middleware.UserAuth
 * + Distribute), so no key is involved: the reply is billed to the signed-in
 * user's balance at official prices. Only official (plaza) models expose this.
 */
export async function postTrial(
  model: string,
  messages: TrialMessage[],
): Promise<string> {
  return postPlaygroundChat(model, messages, {
    maxTokens: 512,
    timeoutMs: 90_000,
    emptyReply: copy.pages.modelDetail.trial.emptyReply,
  })
}
