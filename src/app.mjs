import {
  readBrowserBinding,
  assertIntegrationOrigin,
} from "./features/calendly/browser-binding.mjs";
import { resolveRoute } from "./routes.mjs";
import { withCors } from "./cors.mjs";
// Standard Request/Response handler shared by Node and the Workers deployment.
import { validateEvents } from "./events.mjs";
import { ApiFailure } from "./errors.mjs";
import { readJson } from "./json-body.mjs";
const headers = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow",
};
function createHandler({
  directory,
  queue,
  availability,
  verifyIdentity,
  accounts,
  platform,
  eventStore,
  eventLimiter,
  accountLimiter,
  ai,
} = {}) {
  return async function handle(request) {
    const requestId = crypto.randomUUID();
    const reply = (data, status = 200, extraHeaders = {}) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { ...headers, "x-request-id": requestId, ...extraHeaders },
      });
    const error = (code, status, extraHeaders) =>
      reply({ code, requestId }, status, extraHeaders);
    const url = new URL(request.url);
    if (url.pathname === "/v1/health" && request.method === "GET")
      return reply({ status: "ok", contractVersion: "0.16.0" });
    if (url.pathname === "/v1/events") {
      if (request.method !== "POST") return error("method_not_allowed", 405);
      if (
        request.headers.get("dnt") === "1" ||
        request.headers.get("sec-gpc") === "1"
      )
        return new Response(null, { status: 204, headers });
      if (!request.headers.get("content-type")?.startsWith("application/json"))
        return error("invalid_events", 415);
      const advertised = Number(request.headers.get("content-length") || 0);
      if (!Number.isFinite(advertised) || advertised > 20000)
        return error("payload_too_large", 413);
      if (!eventStore) return error("service_not_ready", 503);
      if (eventLimiter) {
        try {
          if (!(await eventLimiter(request))) return error("rate_limited", 429);
        } catch {
          return error("temporarily_unavailable", 503);
        }
      }
      let batch;
      try {
        const reader = request.body?.getReader();
        if (!reader) return error("invalid_events", 400);
        const chunks = [];
        let size = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 20000) {
            await reader.cancel();
            return error("payload_too_large", 413);
          }
          chunks.push(value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        batch = validateEvents(JSON.parse(new TextDecoder().decode(bytes)));
      } catch {
        return error("invalid_events", 400);
      }
      try {
        await eventStore.append(batch);
        return reply({ accepted: true }, 202);
      } catch {
        return error("temporarily_unavailable", 503);
      }
    }
    const route = resolveRoute(url.pathname);
    if (!route) return error("not_found", 404);
    if (route.kind === "calendlyCallback") {
      if (request.method !== "GET") return error("method_not_allowed", 405);
      if (!accounts?.receiveCalendlyCallback)
        return error("service_not_ready", 503, {
          "referrer-policy": "no-referrer",
        });
      try {
        if (
          [...url.searchParams.keys()].some(
            (key) =>
              !["state", "code", "error", "error_description"].includes(key),
          ) ||
          [...url.searchParams.keys()].length !==
            new Set(url.searchParams.keys()).size
        )
          throw new ApiFailure("calendly_callback_invalid", 400);
        const state = url.searchParams.get("state"),
          code = url.searchParams.get("code"),
          denied = url.searchParams.has("error");
        if (
          url.search.length > 4096 ||
          (url.searchParams.get("error_description") || "").length > 1024 ||
          (!denied && url.searchParams.has("error_description"))
        )
          throw new ApiFailure("calendly_callback_invalid", 400);
        if (
          denied &&
          (!/^[a-z_]{1,80}$/.test(url.searchParams.get("error") || "") ||
            (url.searchParams.get("error_description") || "").length > 1024)
        )
          throw new ApiFailure("calendly_callback_invalid", 400);
        if (accountLimiter && !(await accountLimiter(request, "request")))
          return error("rate_limited", 429, {
            "retry-after": "60",
            "referrer-policy": "no-referrer",
          });
        const binding = await readBrowserBinding(request);
        await accounts.receiveCalendlyCallback({
          state,
          code,
          denied,
          bindingHash: binding.hash,
        });
        return new Response(null, {
          status: 303,
          headers: {
            ...headers,
            "x-request-id": requestId,
            "referrer-policy": "no-referrer",
            location: "https://app.booking.aladdinpop.com/app/",
          },
        });
      } catch (failure) {
        if (request.headers.get("sec-fetch-mode") === "navigate")
          return new Response(null, {
            status: 303,
            headers: {
              ...headers,
              "x-request-id": requestId,
              "referrer-policy": "no-referrer",
              location: "https://app.booking.aladdinpop.com/app/",
            },
          });
        return error(
          failure instanceof ApiFailure
            ? failure.code
            : "temporarily_unavailable",
          failure instanceof ApiFailure ? failure.status : 503,
          { "referrer-policy": "no-referrer" },
        );
      }
    }
    if (!route.methods.includes(request.method))
      return error("method_not_allowed", 405);
    if (request.method !== "GET" && url.search)
      return error("invalid_request", 400);
    if (route.kind === "publicQueue") {
      if (url.search) return error("invalid_request", 400);
      if (!queue) return error("service_not_ready", 503);
      try {
        return reply(await queue.getPublicClinicQueue(route.slug));
      } catch (failure) {
        return failure instanceof ApiFailure
          ? error(failure.code, failure.status)
          : error("temporarily_unavailable", 503);
      }
    }
    if (route.kind === "publicSlot") {
      if (url.search) return error("invalid_request", 400);
      if (!availability) return error("service_not_ready", 503);
      try {
        return reply(
          await availability.getPublicSlot(route.slug, route.slotId),
        );
      } catch (failure) {
        return failure instanceof ApiFailure
          ? error(failure.code, failure.status)
          : error("temporarily_unavailable", 503);
      }
    }
    if (route.kind === "publicSlots") {
      if (!availability) return error("service_not_ready", 503);
      try {
        return reply(
          await availability.listPublicSlots(
            route.slug,
            Object.fromEntries(url.searchParams),
          ),
        );
      } catch (failure) {
        return failure instanceof ApiFailure
          ? error(failure.code, failure.status)
          : error("temporarily_unavailable", 503);
      }
    }
    if (route.kind === "directoryList" || route.kind === "publicClinic") {
      if (!directory) return error("service_not_ready", 503);
      try {
        return reply(
          route.kind === "directoryList"
            ? await directory.list(Object.fromEntries(url.searchParams))
            : await directory.get(route.slug),
        );
      } catch (failure) {
        return failure instanceof ApiFailure
          ? error(failure.code, failure.status)
          : error("temporarily_unavailable", 503);
      }
    }
    const match = /^Bearer ([^\s]+)$/.exec(
      request.headers.get("authorization") || "",
    );
    if (!match) return error("sign_in_required", 401);
    const platformRoute = route.kind.startsWith("platform");
    if (!verifyIdentity || !(platformRoute ? platform : accounts))
      return error("service_not_ready", 503);
    if (accountLimiter) {
      try {
        if (!(await accountLimiter(request, "request")))
          return error("rate_limited", 429, { "retry-after": "60" });
      } catch {
        return error("temporarily_unavailable", 503, {"x-bookwell-service-stage":"request_limit"});
      }
    }
    let identity;
    try {
      identity = await verifyIdentity(match[1]);
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.status === 503)
        return error(failure.code, 503, {"x-bookwell-service-stage":"identity"});
      return error("sign_in_required", 401);
    }
    if (!identity?.uid || identity.emailVerified !== true)
      return error("verification_required", 403);
    if (accountLimiter && request.method !== "GET") {
      try {
        if (!(await accountLimiter(request, "write", identity)))
          return error("rate_limited", 429, { "retry-after": "60" });
      } catch {
        return error("temporarily_unavailable", 503, {"x-bookwell-service-stage":"write_limit"});
      }
    }
    try {
      if(route.kind==='aiConfiguration'||route.kind==='aiTurns'){
       if(request.method!=='POST')return error('method_not_allowed',405);
       if(url.search)return error('invalid_ai_request',400);
       if(!ai)return error('service_not_ready',503);
       const host=typeof ai==='function'?ai(identity):ai;
       if(!host)return error('service_not_ready',503);
       const body=await readJson(request,{limit:8192});
       const region=request.cf?.country;
       if(route.kind==='aiConfiguration'){
        if(!body||Object.keys(body).some(k=>k!=='adultConfirmed')||body.adultConfirmed!==true)return error('ai_adult_confirmation_required',403);
        return reply(await host.configuration(identity,{region,adultConfirmed:true}));
       }
       return reply(await host.submit(identity,request,body,{region}));
      }
      if (route.kind.startsWith("push")) {
        if (url.search) return error("invalid_request", 400);
        const method =
          route.kind === "pushConfiguration"
            ? "getMyPushConfiguration"
            : route.kind === "pushWeb"
              ? "registerMyWebPush"
              : route.kind === "pushAndroid"
                ? "registerMyAndroidPush"
                : route.kind === "pushTest"
                  ? "testMyPushInstallation"
                  : request.method === "DELETE"
                    ? "disableMyPushInstallation"
                    : "getMyPushInstallation";
        if (typeof accounts[method] !== "function")
          return error("service_not_ready", 503);
        const args = [identity];
        if (route.installationId) args.push(route.installationId);
        if (request.method !== "GET")
          args.push(await readJson(request, { limit: 8192 }));
        return reply(
          await accounts[method](...args),
          route.kind === "pushTest" ? 202 : 200,
        );
      }
      if (
        [
          "calendlyConnection",
          "calendlyAuthorize",
          "calendlyComplete",
        ].includes(route.kind)
      ) {
        if (!accounts.getCalendlyConnection)
          return error("service_not_ready", 503);
        if (url.search) return error("invalid_request", 400);
        if (route.kind === "calendlyConnection" && request.method === "GET")
          return reply(
            await accounts.getCalendlyConnection(identity, route.clinicId),
          );
        if (route.kind === "calendlyConnection")
          return reply(
            await accounts.disconnectCalendly(
              identity,
              route.clinicId,
              await readJson(request, { limit: 2048 }),
            ),
          );
        assertIntegrationOrigin(request);
        const binding = await readBrowserBinding(request, {
            create: route.kind === "calendlyAuthorize",
          }),
          input = await readJson(request, { limit: 2048 });
        if (route.kind === "calendlyAuthorize")
          return reply(
            await accounts.beginCalendlyAuthorization(
              identity,
              route.clinicId,
              input,
              binding.hash,
            ),
            200,
            {
              "set-cookie": binding.setCookie,
              "referrer-policy": "no-referrer",
            },
          );
        return reply(
          await accounts.completeCalendlyAuthorization(
            identity,
            route.clinicId,
            input,
            binding.hash,
          ),
        );
      }
      if (platformRoute) {
        // Deny non-admins before reading mutation input or running private queries.
        if (route.kind !== "platformAccess")
          await platform.getPlatformAccess(identity);
        if (
          ["platformAccess", "platformOverview"].includes(route.kind) &&
          url.search
        )
          return error("invalid_request", 400);
        const options = Object.fromEntries(url.searchParams);
        // Reject duplicate pagination keys rather than silently accepting a different request.
        if ([...url.searchParams.keys()].length !== Object.keys(options).length)
          return error("invalid_pagination", 400);
        if (route.kind === "platformAccess")
          return reply(await platform.getPlatformAccess(identity));
        if (route.kind === "platformOverview")
          return reply(await platform.getPlatformOverview(identity));
        if (route.kind === "platformClinics")
          return reply(await platform.getPlatformClinics(identity, options));
        if (route.kind === "platformAudit")
          return reply(await platform.getPlatformAudit(identity, options));
        if (route.kind === "platformModeration")
          return reply(
            await platform.updatePlatformClinicModeration(
              identity,
              route.clinicId,
              await readJson(request),
            ),
          );
      }
      if (url.pathname === "/v1/session")
        return reply(await accounts.createSession(identity));
      if (url.pathname === "/v1/me" && request.method === "GET")
        return reply(await accounts.getAccount(identity));
      if (url.pathname === "/v1/me" && request.method === "PATCH")
        return reply(
          await accounts.updateProfile(identity, await readJson(request)),
        );
      if (
        [
          "myVideo",
          "clinicVideo",
          "videoAdmission",
          "videoSession",
          "videoEnd",
          "videoSignals",
        ].includes(route.kind)
      ) {
        const options = Object.fromEntries(url.searchParams);
        if ([...url.searchParams.keys()].length !== Object.keys(options).length)
          return error("invalid_video_cursor", 400);
        if (
          !(route.kind === "videoSignals" && request.method === "GET") &&
          url.search
        )
          return error("invalid_request", 400);
        if (route.kind === "myVideo")
          return reply(
            request.method === "GET"
              ? await accounts.getMyVideoConsultation(
                  identity,
                  route.appointmentId,
                )
              : await accounts.requestVideoConsultation(
                  identity,
                  route.appointmentId,
                  await readJson(request),
                ),
          );
        if (route.kind === "clinicVideo")
          return reply(
            await accounts.getClinicVideoConsultation(
              identity,
              route.clinicId,
              route.appointmentId,
            ),
          );
        if (route.kind === "videoAdmission")
          return reply(
            await accounts.admitVideoConsultation(
              identity,
              route.clinicId,
              route.appointmentId,
              await readJson(request),
            ),
          );
        if (route.kind === "videoSession")
          return reply(
            await accounts.getVideoSession(identity, route.sessionId),
          );
        if (route.kind === "videoEnd")
          return reply(
            await accounts.endVideoConsultation(
              identity,
              route.sessionId,
              await readJson(request),
            ),
          );
        if (request.method === "POST")
          return reply(
            await accounts.sendVideoSignal(
              identity,
              route.sessionId,
              await readJson(request, { limit: 140000 }),
            ),
          );
        if (
          Object.keys(options).some(
            (key) => !["epoch", "after"].includes(key),
          ) ||
          (options.after !== undefined &&
            !/^(0|[1-9][0-9]{0,15})$/.test(options.after))
        )
          return error("invalid_video_cursor", 400);
        return reply(
          await accounts.getVideoSignals(identity, route.sessionId, {
            epoch: options.epoch,
            after: options.after === undefined ? 0 : Number(options.after),
          }),
        );
      }
      if (route.kind === "notifications") {
        const options = Object.fromEntries(url.searchParams);
        if ([...url.searchParams.keys()].length !== Object.keys(options).length)
          return error("invalid_pagination", 400);
        return reply(await accounts.getMyNotifications(identity, options));
      }
      if (route.kind === "notificationRead") {
        if (url.search) return error("invalid_request", 400);
        return reply(
          await accounts.markMyNotificationRead(
            identity,
            route.notificationId,
            await readJson(request),
          ),
        );
      }
      if (route.kind === "staffAppointment") {
        if (url.search) return error("invalid_request", 400);
        return reply(
          await accounts.getClinicAppointment(
            identity,
            route.clinicId,
            route.appointmentId,
          ),
        );
      }
      if (route.kind === "staffQueue") {
        const options = Object.fromEntries(url.searchParams);
        if ([...url.searchParams.keys()].length !== Object.keys(options).length)
          return error("invalid_pagination", 400);
        return reply(
          await accounts.getStaffClinicQueue(identity, route.clinicId, options),
        );
      }
      if (route.kind === "myQueue") {
        if (url.search) return error("invalid_request", 400);
        return reply(
          await accounts.getMyAppointmentQueue(identity, route.appointmentId),
        );
      }
      if (route.kind === "consultation")
        return reply(
          await accounts[
            route.transition === "start"
              ? "startClinicConsultation"
              : "completeClinicConsultation"
          ](
            identity,
            route.clinicId,
            route.appointmentId,
            await readJson(request),
          ),
        );
      if (route.kind === "arrival")
        return reply(
          await accounts.requestAppointmentArrival(
            identity,
            route.appointmentId,
            await readJson(request),
          ),
        );
      if(route.kind==='bookingPhoneLookup'){
        if(url.search)return error('invalid_request',400);
        return reply(await accounts.lookupClinicBookingsByPhone(identity,route.clinicId,await readJson(request)));
      }
      if(route.kind==='queueControl'){
        if(url.search)return error('invalid_request',400);
        const method=route.action==='next'?'moveClinicQueueNext':request.method==='GET'?'getClinicQueueSettings':'updateClinicQueueSettings';
        return reply(await accounts[method](identity,route.clinicId,...(request.method==='GET'?[]:[await readJson(request)])));
      }
      if(route.kind==='officeAppointments'){
        if(url.search && (request.method!=='GET'||route.appointmentId))return error('invalid_request',400);
        if(!route.appointmentId)return reply(request.method==='GET'
          ?await accounts.listOfficeAppointments(identity,route.clinicId,Object.fromEntries(url.searchParams))
          :await accounts.createOfficeAppointment(identity,route.clinicId,await readJson(request)));
        if(!route.action)return reply(await accounts.getOfficeAppointment(identity,route.clinicId,route.appointmentId));
        const method={confirmation:'confirmOfficeAppointmentBooking',arrival:'confirmOfficeAppointmentArrival',rejection:'rejectOfficeAppointment','consultation/start':'startOfficeConsultation','consultation/complete':'completeOfficeConsultation'}[route.action];
        return reply(await accounts[method](identity,route.clinicId,route.appointmentId,await readJson(request)));
      }
      if(route.kind==='bookingDecision' && url.search)return error('invalid_request',400);
      if (route.kind === "bookingDecision")
        return reply(await accounts[route.decision === "confirmation" ? "confirmClinicAppointmentBooking" : "rejectClinicAppointmentBooking"](identity,route.clinicId,route.appointmentId,await readJson(request)));
      if (route.kind === "checkIn")
        return reply(
          await accounts.confirmAppointmentCheckIn(
            identity,
            route.clinicId,
            route.appointmentId,
            await readJson(request),
          ),
        );
      if (route.kind === "clinicAppointments")
        return reply(
          await accounts.getClinicAppointments(
            identity,
            route.clinicId,
            Object.fromEntries(url.searchParams),
          ),
        );
      if (route.kind === "appointments")
        return reply(
          await accounts.bookAppointment(identity, await readJson(request)),
          201,
        );
      if (route.kind === "myAppointments")
        return reply(
          await accounts.listMyAppointments(
            identity,
            Object.fromEntries(url.searchParams),
          ),
        );
      if (route.kind === "myAppointment" && url.search)
        return error("invalid_request", 400);
      if (route.kind === "myAppointment")
        return reply(
          request.method === "GET"
            ? await accounts.getMyAppointment(identity, route.appointmentId)
            : await accounts.cancelMyAppointment(identity, route.appointmentId),
        );
      if (route.kind === "clinics")
        return reply(
          await accounts.createClinic(identity, await readJson(request)),
          201,
        );
      if (route.kind === "directorySettings")
        return reply(
          request.method === "GET"
            ? await accounts.getClinicDirectorySettings(
                identity,
                route.clinicId,
              )
            : await accounts.updateClinicDirectorySettings(
                identity,
                route.clinicId,
                await readJson(request),
              ),
        );
      if (route.kind === "slots")
        return reply(
          request.method === "GET"
            ? await accounts.listManagedSlots(
                identity,
                route.clinicId,
                Object.fromEntries(url.searchParams),
              )
            : await accounts.createSlot(
                identity,
                route.clinicId,
                await readJson(request),
              ),
          request.method === "POST" ? 201 : 200,
        );
      if (route.kind === "cancelSlot")
        return reply(
          await accounts.cancelSlot(identity, route.clinicId, route.slotId),
        );
      const pagination = {
        limit: url.searchParams.get("limit"),
        after: url.searchParams.get("after"),
      };
      if (route.kind === "staff")
        return reply(
          await accounts.getStaff(identity, route.clinicId, pagination),
        );
      if (route.kind === "invitations" && request.method === "GET")
        return reply(
          await accounts.getInvitations(identity, route.clinicId, pagination),
        );
      if (route.kind === "invitations")
        return reply(
          await accounts.createInvitation(
            identity,
            route.clinicId,
            await readJson(request),
          ),
          201,
        );
      if (route.kind === "previewInvitation")
        return reply(
          await accounts.previewInvitation(identity, await readJson(request)),
        );
      if (route.kind === "acceptInvitation")
        return reply(
          await accounts.acceptInvitation(identity, await readJson(request)),
        );
      if (route.kind === "revokeInvitation")
        return reply(
          await accounts.revokeInvitation(
            identity,
            route.clinicId,
            route.invitationId,
          ),
        );
      if (route.kind === "removeStaff")
        return reply(
          await accounts.removeStaff(identity, route.clinicId, route.accountId),
        );
      return error("not_found", 404);
    } catch (failure) {
      return failure instanceof ApiFailure
        ? error(failure.code, failure.status, failure.status === 503 ? {"x-bookwell-service-stage":"account"} : failure.status===429&&Number.isSafeInteger(failure.retryAfterSeconds)?{"retry-after":String(failure.retryAfterSeconds)}:{})
        : error("temporarily_unavailable", 503, {"x-bookwell-service-stage":"account"});
    }
  };
}

export function createApp(options = {}) {
  return withCors(createHandler(options), options.allowedOrigins);
}
