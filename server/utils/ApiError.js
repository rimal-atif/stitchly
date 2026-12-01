// An error with an HTTP status code. Throw it from controllers or middleware:
//   throw new ApiError(401, 'Invalid email or password');
// Express 5 forwards thrown errors (including in async functions) to the error handler.
class ApiError extends Error {
  constructor(statusCode, message, details) {
    super(message);
    this.statusCode = statusCode;
    if (details) this.details = details;
  }
}

export default ApiError;
