/**
 * GPMS Entry Point
 * =================
 * Only doGet() and doPost() live here.
 * Nothing else.
 */

/**
 * Handles GET requests.
 * Used for health checks and simple reads.
 *
 * @param {Object} e - Event object from Apps Script.
 * @returns {ContentOutput} JSON response.
 */
function doGet(e) {
  try {
    var action = e.parameter.action;

    // Health check — no action needed
    if (!action) {
      return success('GPMS Backend is running', {
        version: '1.0.0',
        timestamp: now(),
      });
    }

    // SECURITY: GET requests cannot carry the shared secret safely (it would
    // end up in URLs and logs), so no action may run over GET.
    // All real traffic arrives as POST from the Next.js server.
    return error(ERROR_CODES.UNAUTHORIZED, 'Actions must be sent as POST');
  } catch (err) {
    return error(
      ERROR_CODES.INTERNAL_ERROR,
      'GET request failed: ' + err.message
    );
  }
}

/**
 * Handles POST requests.
 * All mutations go through here as JSON.
 *
 * Expected body:
 * {
 *   "action": "createDonation",
 *   "payload": { ... }
 * }
 *
 * @param {Object} e - Event object from Apps Script.
 * @returns {ContentOutput} JSON response.
 */
function doPost(e) {
  try {
    var body = JSON.parse(e.postData.contents);

    // SECURITY: only the Next.js server knows the shared secret.
    // Reject everything else before any routing or user lookup happens.
    if (!isValidBackendSecret(body.secret)) {
      return error(ERROR_CODES.UNAUTHORIZED, 'Unauthorized');
    }

    var action = body.action;
    var payload = body.payload || {};

    // V2.6: Log correlation ID if present (set by Next.js proxy layer).
    // Search Apps Script execution logs for this ID to trace a specific request.
    var requestId = payload.requestId || '';
    if (requestId) {
      console.log('[GPMS] requestId=' + requestId + ' action=' + (action || 'unknown') + ' received');
    }

    return dispatch(action, payload);
  } catch (err) {
    return error(
      ERROR_CODES.INTERNAL_ERROR,
      'POST request failed: ' + err.message
    );
  }
}

/**
 * Checks the shared secret sent by the Next.js server.
 *
 * The expected value lives in Script Properties under BACKEND_SECRET
 * (Project Settings → Script Properties). It must match APPS_SCRIPT_SECRET
 * in Vercel. If the property is missing, every request is rejected
 * (fail closed).
 *
 * @param {*} provided - The `secret` field from the request body.
 * @returns {boolean} True only if it matches the stored secret.
 */
function isValidBackendSecret(provided) {
  var expected = PropertiesService.getScriptProperties().getProperty('BACKEND_SECRET');
  if (!expected || typeof provided !== 'string') {
    return false;
  }
  if (provided.length !== expected.length) {
    return false;
  }
  // Compare every character so timing does not reveal how much matched.
  var diff = 0;
  for (var i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  }
  return diff === 0;
}
