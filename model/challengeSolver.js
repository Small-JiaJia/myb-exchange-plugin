import CaptchaProvider from './captcha/provider.js'

/**
 * 兑换命中风控/验证码后，从响应提取 gt/challenge，交给验证码服务求解并回交校验。
 * 只负责验证码流程；重试、停止与结果分档由 exchangeRunner 决定。
 */
export async function solveChallenge ({ stopSignal, res, mysApi }) {
  try {
    const identity = stopSignal.identity
    const credential = stopSignal.credential
    let { gt, challenge } = CaptchaProvider.extractChallengeData(res)
    if (!gt || !challenge) {
      const created = await mysApi.createVerification(Number(res?.retcode) === 1028)
      if (created?.retcode !== 0) {
        return { ok: false, reason: `create-verification-failed:${created?.retcode ?? '?'}` }
      }
      const data = CaptchaProvider.extractChallengeData(created)
      gt = data.gt
      challenge = data.challenge
    }
    if (!gt || !challenge) return { ok: false, reason: 'no-challenge-data' }

    const cap = await CaptchaProvider.solveForExchange({
      identity,
      credential,
      gt,
      challenge,
      device: mysApi.device,
      requireValidate: true
    })
    if (!cap?.ok) return { ok: false, reason: cap?.reason || 'captcha-failed' }

    let finalChallenge = String(cap.challenge || challenge)
    if (cap.validate) {
      const verified = await mysApi.verifyCaptcha(gt, finalChallenge, cap.validate)
      if (verified?.retcode !== 0) {
        return { ok: false, reason: `verify-failed:${verified?.retcode ?? '?'}` }
      }
      if (verified.data?.challenge) finalChallenge = String(verified.data.challenge)
    }
    return {
      ok: true,
      headers: { 'x-rpc-challenge': finalChallenge },
      challenge: finalChallenge,
      provider: cap.provider || ''
    }
  } catch (e) {
    return { ok: false, reason: e?.message || 'captcha-exception' }
  }
}

export default { solveChallenge }
