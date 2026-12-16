import {sharedBudgetHttp} from './features/ai/shared-budget-http.mjs';
import {runtimeAi} from './features/ai/runtime.mjs';
import {d1ProviderBudget} from './features/ai/provider-budget.mjs';
import { pushOptions } from "./features/push/config.mjs";
import { dispatchPush } from "./features/push/d1-delivery.mjs";
import { calendlyOptions } from "./features/calendly/config.mjs";
import { expireVideoSessions } from "./features/video/d1-video.mjs";
import { publicQueue } from "./features/queue/d1-queue.mjs";
import {
  d1Platform,
  parseAdminUids,
} from "./features/platform/d1-platform.mjs";
import { publicAvailability } from "./features/availability/d1-availability.mjs";
import {
  accountBindingsReady,
  cloudflareAccountLimiter,
} from "./features/auth/request-limits.mjs";
import { publicDirectory } from "./features/directory/d1-directory.mjs";
import { d1Accounts } from "./features/accounts/d1-accounts.mjs";
import { createLiveFirebaseVerifier } from "./features/auth/firebase-liveness.mjs";
import { createApp } from "./app.mjs";
import { d1EventStore } from "./events.mjs";
// Bind only a dedicated Bookwell D1 database after migration/acceptance.
export default {
  fetch: async (request, env, ctx) => {
    if(new URL(request.url).pathname==='/v1/internal/ai/budget')return sharedBudgetHttp(request,env);
    const push = pushOptions(env);
    const directory=env?.DB?publicDirectory(env.DB):undefined;
    const availability=env?.DB?publicAvailability(env.DB):undefined;
    const accounts=env?.ACCOUNT_API_ENABLED==='true'&&env?.DB&&accountBindingsReady(env)?d1Accounts(env.DB,{invitationKey:env.INVITATION_LINK_KEY,calendly:calendlyOptions(env),push}):undefined;
    const response = await createApp({
      ai: accounts?runtimeAi(env,{accounts,directory,availability,request}):undefined,
      queue: env?.DB ? publicQueue(env.DB) : undefined,
      directory,
      availability,
      verifyIdentity: createLiveFirebaseVerifier({
        apiKey: env?.FIREBASE_WEB_API_KEY,
      }),
      platform:
        env?.PLATFORM_ADMIN_ENABLED === "true" &&
        env?.DB &&
        accountBindingsReady(env) &&
        env?.PLATFORM_ADMIN_UIDS &&
        env?.PLATFORM_AUDIT_HMAC_KEY
          ? d1Platform(env.DB, {
              adminUids: () => parseAdminUids(env.PLATFORM_ADMIN_UIDS),
              auditKey: env.PLATFORM_AUDIT_HMAC_KEY,
            })
          : undefined,
      accounts,
      accountLimiter: cloudflareAccountLimiter(env),
      eventStore:
        env?.DB && env?.EVENT_RATE_LIMITER ? d1EventStore(env.DB) : undefined,
      eventLimiter: async (request) => {
        const ip = request.headers.get("cf-connecting-ip");
        if (!ip) return false;
        return (await env.EVENT_RATE_LIMITER.limit({ key: ip })).success;
      },
    })(request);
    if (
      push &&
      ctx?.waitUntil &&
      request.method !== "GET" &&
      response.ok &&
      new URL(request.url).pathname !== "/v1/events"
    )
      ctx.waitUntil(dispatchPush(env.DB, push).catch(() => {}));
    return response;
  },
  scheduled: async (_event, env) => {
    if (env?.DB) {
      if (_event?.cron === "* * * * *") {
        await expireVideoSessions(env.DB);
        const push = pushOptions(env);
        if (push) await dispatchPush(env.DB, { ...push, limit: 5 });
        const integration = calendlyOptions(env);
        if (integration)
          await d1Accounts(env.DB, {
            calendly: integration,
          }).maintainCalendlyConnections();
      } else {
        await d1EventStore(env.DB).prune();
        if(env.AI_ENABLED==='true'){
          await env.DB.prepare('DELETE FROM ai_turns WHERE expires_at<=?').bind(Date.now()).run();
          await env.DB.prepare('DELETE FROM ai_usage_reservations WHERE created_at<?').bind(Date.now()-30*86400000).run();
          await d1ProviderBudget(env.DB).prune();
        }
      }
    }
  },
};
