import { jsonResponse, type JsonResponseOptions } from "@travelkit/mock-core";
import type { RapidErrorBody, RapidErrorField } from "./types.js";

export function rapidErrorResponse(
  status: number,
  body: RapidErrorBody,
  options: Omit<JsonResponseOptions, "status"> = {},
): Response {
  return jsonResponse(body, {
    ...options,
    status,
    provider: "expedia-rapid",
    providerVersion: "v3",
  });
}

export function invalidInputError(
  message: string,
  fields?: RapidErrorField[],
  options?: Omit<JsonResponseOptions, "status">,
): Response {
  const body: RapidErrorBody = {
    type: "invalid_input",
    message,
    ...(fields && fields.length > 0 ? { fields } : {}),
  };
  return rapidErrorResponse(400, body, options);
}

export function unauthorizedError(
  message: string,
  hint: string,
  options?: Omit<JsonResponseOptions, "status">,
): Response {
  return rapidErrorResponse(
    401,
    {
      type: "unauthorized",
      message,
    },
    {
      ...options,
      headers: {
        ...options?.headers,
        "X-TravelKit-Auth-Hint": hint,
      },
    },
  );
}

export function notFoundError(
  message: string,
  options?: Omit<JsonResponseOptions, "status">,
): Response {
  return rapidErrorResponse(
    404,
    {
      type: "not_found",
      message,
    },
    options,
  );
}

export function tokenExpiredError(
  options?: Omit<JsonResponseOptions, "status">,
): Response {
  return rapidErrorResponse(
    410,
    {
      type: "token_expired",
      message: "The provided booking or price-check token has expired. Please re-shop availability.",
    },
    options,
  );
}

export function conflictError(
  type: string,
  message: string,
  options?: Omit<JsonResponseOptions, "status">,
): Response {
  return rapidErrorResponse(409, { type, message }, options);
}

export function paymentFailedError(
  message: string,
  options?: Omit<JsonResponseOptions, "status">,
): Response {
  return rapidErrorResponse(
    402,
    {
      type: "payment_failed",
      message,
      errors: [
        {
          type: "card_declined",
          message: "The payment instrument was declined by the simulated issuing bank.",
        },
      ],
    },
    options,
  );
}

export function rateLimitError(
  retryAfterSeconds: number,
  reason: "scenario" | "mock-quota",
  options?: Omit<JsonResponseOptions, "status">,
): Response {
  return rapidErrorResponse(
    429,
    {
      type: "rate_limit_exceeded",
      message: "Rate limit exceeded. Slow down and retry after the indicated interval.",
    },
    {
      ...options,
      headers: {
        ...options?.headers,
        "Retry-After": String(retryAfterSeconds),
        "X-TravelKit-RateLimit-Reason": reason,
      },
    },
  );
}

export function upstream500Error(
  options?: Omit<JsonResponseOptions, "status">,
): Response {
  return rapidErrorResponse(
    500,
    {
      type: "internal_server_error",
      message: "An unexpected upstream error occurred while processing the request.",
    },
    options,
  );
}

export function gatewayTimeoutError(
  options?: Omit<JsonResponseOptions, "status">,
): Response {
  return rapidErrorResponse(
    504,
    {
      type: "service_unavailable",
      message: "The simulated upstream lodging supplier timed out.",
    },
    options,
  );
}
