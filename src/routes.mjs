const fixed = new Map([
  ["/v1/me/ai/configuration", {kind:"aiConfiguration",methods:["POST"]}],
  ["/v1/me/ai/turns", {kind:"aiTurns",methods:["POST"]}],
  [
    "/v1/me/push/configuration",
    { kind: "pushConfiguration", methods: ["GET"] },
  ],
  ["/v1/me/push/web", { kind: "pushWeb", methods: ["POST"] }],
  ["/v1/me/push/android", { kind: "pushAndroid", methods: ["POST"] }],
  [
    "/v1/integrations/calendly/callback",
    { kind: "calendlyCallback", methods: ["GET"] },
  ],
  ["/v1/me/notifications", { kind: "notifications", methods: ["GET"] }],
  ["/v1/platform/access", { kind: "platformAccess", methods: ["GET"] }],
  ["/v1/platform/overview", { kind: "platformOverview", methods: ["GET"] }],
  ["/v1/platform/clinics", { kind: "platformClinics", methods: ["GET"] }],
  ["/v1/platform/audit", { kind: "platformAudit", methods: ["GET"] }],
  ["/v1/appointments", { kind: "appointments", methods: ["POST"] }],
  ["/v1/me/appointments", { kind: "myAppointments", methods: ["GET"] }],
  ["/v1/directory", { kind: "directoryList", methods: ["GET"] }],
  ["/v1/health", { kind: "health", methods: ["GET"] }],
  ["/v1/events", { kind: "events", methods: ["POST"] }],
  ["/v1/session", { kind: "session", methods: ["POST"] }],
  ["/v1/me", { kind: "me", methods: ["GET", "PATCH"] }],
  ["/v1/clinics", { kind: "clinics", methods: ["POST"] }],
  ["/v1/invitations/preview", { kind: "previewInvitation", methods: ["POST"] }],
  ["/v1/invitations/accept", { kind: "acceptInvitation", methods: ["POST"] }],
]);
export function resolveRoute(path) {
  if (fixed.has(path)) return fixed.get(path);
  const push =
    /^\/v1\/me\/push\/installations\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(\/test)?$/.exec(
      path,
    );
  if (push)
    return {
      kind: push[2] ? "pushTest" : "pushInstallation",
      installationId: push[1],
      methods: push[2] ? ["POST"] : ["GET", "DELETE"],
    };
  const calendly =
    /^\/v1\/clinics\/([1-9][0-9]{0,15})\/integrations\/calendly(\/authorize|\/complete)?$/.exec(
      path,
    );
  if (calendly) {
    const clinicId = Number(calendly[1]);
    return Number.isSafeInteger(clinicId)
      ? {
          kind:
            calendly[2] === "/authorize"
              ? "calendlyAuthorize"
              : calendly[2] === "/complete"
                ? "calendlyComplete"
                : "calendlyConnection",
          clinicId,
          methods: calendly[2] ? ["POST"] : ["GET", "DELETE"],
        }
      : null;
  }
  const videoId =
    "([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})";
  const myVideo = new RegExp(
    "^/v1/me/appointments/" + videoId + "/video$",
  ).exec(path);
  if (myVideo)
    return {
      kind: "myVideo",
      appointmentId: myVideo[1],
      methods: ["GET", "POST"],
    };
  const clinicVideo = new RegExp(
    "^/v1/clinics/([1-9][0-9]{0,15})/appointments/" +
      videoId +
      "/video(/admit)?$",
  ).exec(path);
  if (clinicVideo) {
    const clinicId = Number(clinicVideo[1]);
    return Number.isSafeInteger(clinicId)
      ? {
          kind: clinicVideo[3] ? "videoAdmission" : "clinicVideo",
          clinicId,
          appointmentId: clinicVideo[2],
          methods: clinicVideo[3] ? ["POST"] : ["GET"],
        }
      : null;
  }
  const video = new RegExp("^/v1/video/" + videoId + "(/signals|/end)?$").exec(
    path,
  );
  if (video)
    return {
      kind:
        video[2] === "/signals"
          ? "videoSignals"
          : video[2] === "/end"
            ? "videoEnd"
            : "videoSession",
      sessionId: video[1],
      methods:
        video[2] === "/signals"
          ? ["GET", "POST"]
          : video[2] === "/end"
            ? ["POST"]
            : ["GET"],
    };
  const notificationRead =
    /^\/v1\/me\/notifications\/([1-9][0-9]{0,15})\/read$/.exec(path);
  if (notificationRead) {
    const notificationId = Number(notificationRead[1]);
    return Number.isSafeInteger(notificationId)
      ? { kind: "notificationRead", notificationId, methods: ["POST"] }
      : null;
  }
  const staffAppointment =
    /^\/v1\/clinics\/([1-9][0-9]{0,15})\/appointments\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(
      path,
    );
  if (staffAppointment) {
    const clinicId = Number(staffAppointment[1]);
    return Number.isSafeInteger(clinicId)
      ? {
          kind: "staffAppointment",
          clinicId,
          appointmentId: staffAppointment[2],
          methods: ["GET"],
        }
      : null;
  }
  const staffQueue = /^\/v1\/clinics\/([1-9][0-9]{0,15})\/queue$/.exec(path);
  if (staffQueue) {
    const clinicId = Number(staffQueue[1]);
    return Number.isSafeInteger(clinicId)
      ? { kind: "staffQueue", clinicId, methods: ["GET"] }
      : null;
  }

  const queue =
    /^\/v1\/(directory\/(clinic-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})|me\/appointments\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}))\/queue$/.exec(
      path,
    );
  if (queue)
    return queue[2]
      ? { kind: "publicQueue", slug: queue[2], methods: ["GET"] }
      : { kind: "myQueue", appointmentId: queue[3], methods: ["GET"] };
  const consultation =
    /^\/v1\/clinics\/([1-9][0-9]{0,15})\/appointments\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/consultation\/(start|complete)$/.exec(
      path,
    );
  if (consultation) {
    const clinicId = Number(consultation[1]);
    return Number.isSafeInteger(clinicId)
      ? {
          kind: "consultation",
          clinicId,
          appointmentId: consultation[2],
          transition: consultation[3],
          methods: ["POST"],
        }
      : null;
  }

  const moderation =
    /^\/v1\/platform\/clinics\/([1-9][0-9]{0,15})\/moderation$/.exec(path);
  if (moderation) {
    const clinicId = Number(moderation[1]);
    return Number.isSafeInteger(clinicId)
      ? { kind: "platformModeration", clinicId, methods: ["PATCH"] }
      : null;
  }
  const arrival =
    /^\/v1\/me\/appointments\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/arrival$/.exec(
      path,
    );
  if (arrival)
    return { kind: "arrival", appointmentId: arrival[1], methods: ["POST"] };
  const queueControl=/^\/v1\/clinics\/([1-9][0-9]{0,15})\/queue\/(settings|next)$/.exec(path);
  if(queueControl){const clinicId=Number(queueControl[1]);return Number.isSafeInteger(clinicId)?{kind:'queueControl',clinicId,action:queueControl[2],methods:queueControl[2]==='settings'?['GET','PATCH']:['POST']}:null;}
  const phoneLookup=/^\/v1\/clinics\/([1-9][0-9]{0,15})\/appointments\/lookup$/.exec(path);
  if(phoneLookup){const clinicId=Number(phoneLookup[1]);return Number.isSafeInteger(clinicId)?{kind:'bookingPhoneLookup',clinicId,methods:['POST']}:null;}
  const office = new RegExp("^/v1/clinics/([1-9][0-9]{0,15})/office-appointments(?:/"+videoId+"(?:/(confirmation|arrival|rejection|consultation/start|consultation/complete))?)?$").exec(path);
  if(office){const clinicId=Number(office[1]);return Number.isSafeInteger(clinicId)?{kind:'officeAppointments',clinicId,appointmentId:office[2],action:office[3],methods:office[3]?['POST']:office[2]?['GET']:['GET','POST']}:null;}
  const bookingDecision = new RegExp("^/v1/clinics/([1-9][0-9]{0,15})/appointments/"+videoId+"/(confirmation|rejection)$").exec(path);
  if(bookingDecision){
    const clinicId=Number(bookingDecision[1]);
    return Number.isSafeInteger(clinicId)?{kind:'bookingDecision',clinicId,appointmentId:bookingDecision[2],decision:bookingDecision[3],methods:['POST']}:null;
  }
  const reception =
    /^\/v1\/clinics\/([1-9][0-9]{0,15})\/appointments(?:\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/check-in)?$/.exec(
      path,
    );
  if (reception) {
    const clinicId = Number(reception[1]);
    if (!Number.isSafeInteger(clinicId)) return null;
    return reception[2]
      ? {
          kind: "checkIn",
          clinicId,
          appointmentId: reception[2],
          methods: ["POST"],
        }
      : { kind: "clinicAppointments", clinicId, methods: ["GET"] };
  }
  const myAppointment =
    /^\/v1\/me\/appointments\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(
      path,
    );
  if (myAppointment)
    return {
      kind: "myAppointment",
      appointmentId: myAppointment[1],
      methods: ["GET", "DELETE"],
    };
  const publicSlot =
    /^\/v1\/directory\/(clinic-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/availability\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(
      path,
    );
  if (publicSlot)
    return {
      kind: "publicSlot",
      slug: publicSlot[1],
      slotId: publicSlot[2],
      methods: ["GET"],
    };
  const publicSlots =
    /^\/v1\/directory\/(clinic-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/availability$/.exec(
      path,
    );
  if (publicSlots)
    return { kind: "publicSlots", slug: publicSlots[1], methods: ["GET"] };
  const slots =
    /^\/v1\/clinics\/([1-9][0-9]{0,15})\/slots(?:\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}))?$/.exec(
      path,
    );
  if (slots) {
    const clinicId = Number(slots[1]);
    if (!Number.isSafeInteger(clinicId)) return null;
    return slots[2]
      ? { kind: "cancelSlot", clinicId, slotId: slots[2], methods: ["DELETE"] }
      : { kind: "slots", clinicId, methods: ["GET", "POST"] };
  }
  const publicMatch =
    /^\/v1\/directory\/(clinic-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(
      path,
    );
  if (publicMatch)
    return { kind: "publicClinic", slug: publicMatch[1], methods: ["GET"] };
  const match =
    /^\/v1\/clinics\/([1-9][0-9]{0,15})\/(staff|invitations|directory)(?:\/([0-9a-f-]+))?$/.exec(
      path,
    );
  if (!match) return null;
  const clinicId = Number(match[1]);
  if (!Number.isSafeInteger(clinicId)) return null;
  if (match[2] === "directory")
    return match[3]
      ? null
      : { kind: "directorySettings", clinicId, methods: ["GET", "PATCH"] };
  if (match[2] === "staff") {
    if (!match[3]) return { kind: "staff", clinicId, methods: ["GET"] };
    if (!/^[1-9][0-9]{0,15}$/.test(match[3])) return null;
    const accountId = Number(match[3]);
    return Number.isSafeInteger(accountId)
      ? { kind: "removeStaff", clinicId, accountId, methods: ["DELETE"] }
      : null;
  }
  if (!match[3])
    return { kind: "invitations", clinicId, methods: ["GET", "POST"] };
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
    match[3],
  )
    ? {
        kind: "revokeInvitation",
        clinicId,
        invitationId: match[3],
        methods: ["DELETE"],
      }
    : null;
}
