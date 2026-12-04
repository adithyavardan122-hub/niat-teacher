import { RecaptchaEnterpriseServiceClient } from '@google-cloud/recaptcha-enterprise';

const RECAPTCHA_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'niatteachers';
const RECAPTCHA_SITE_KEY =
  process.env.RECAPTCHA_SITE_KEY || '6LdlGj8uAAAAAMomRB55ETS3YnjbO-7R5CpDOsi3';

let cachedClient = null;

function getRecaptchaClient() {
  if (cachedClient) return cachedClient;

  // Reuse FIREBASE_SERVICE_ACCOUNT_JSON if configured (e.g. on Render), otherwise use ADC
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      const credentials = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
      cachedClient = new RecaptchaEnterpriseServiceClient({ credentials });
      return cachedClient;
    } catch (err) {
      console.warn('[reCAPTCHA Enterprise] Could not parse FIREBASE_SERVICE_ACCOUNT_JSON:', err.message);
    }
  }

  cachedClient = new RecaptchaEnterpriseServiceClient();
  return cachedClient;
}

/**
 * Create an assessment to analyse the risk of a UI action.
 *
 * @param {Object} params
 * @param {string} [params.projectID]
 * @param {string} [params.recaptchaKey]
 * @param {string} params.token - The generated token obtained from grecaptcha.enterprise.execute()
 * @param {string} [params.recaptchaAction] - Expected action name (e.g. 'LOGIN')
 * @returns {Promise<{ valid: boolean, score: number|null, reasons: string[], reason?: string, skipped?: boolean }>}
 */
export async function createAssessment({
  projectID = RECAPTCHA_PROJECT_ID,
  recaptchaKey = RECAPTCHA_SITE_KEY,
  token,
  recaptchaAction = 'LOGIN',
}) {
  if (!token) {
    return { valid: false, score: null, reasons: [], reason: 'Missing reCAPTCHA token' };
  }

  try {
    const client = getRecaptchaClient();
    const projectPath = client.projectPath(projectID);

    const request = {
      assessment: {
        event: {
          token,
          siteKey: recaptchaKey,
        },
      },
      parent: projectPath,
    };

    const [response] = await client.createAssessment(request);

    if (!response.tokenProperties?.valid) {
      const reason = response.tokenProperties?.invalidReason || 'INVALID_TOKEN';
      console.log(`The CreateAssessment call failed because the token was: ${reason}`);
      return { valid: false, score: null, reasons: [], reason };
    }

    if (response.tokenProperties.action === recaptchaAction) {
      const score = response.riskAnalysis?.score ?? null;
      const reasons = response.riskAnalysis?.reasons || [];
      console.log(`The reCAPTCHA score is: ${score}`);
      reasons.forEach((reason) => console.log(reason));

      return {
        valid: score === null ? true : score >= 0.3,
        score,
        reasons,
      };
    } else {
      console.log('The action attribute in your reCAPTCHA tag does not match the action you are expecting to score');
      return { valid: false, score: null, reasons: [], reason: 'ACTION_MISMATCH' };
    }
  } catch (err) {
    // Do not block login if GCP Application Default Credentials are not configured locally
    console.warn('[reCAPTCHA Enterprise] Assessment skipped (credentials/API unavailable):', err.message);
    return { valid: true, score: null, reasons: [], skipped: true };
  }
}
