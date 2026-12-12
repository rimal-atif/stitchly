// 404 handler for unknown routes
export const notFound = (req, res, next) => {
  const error = new Error(`Not found: ${req.originalUrl}`);
  error.statusCode = 404;
  next(error);
};

// Central error handler — every error ends up here and is returned as JSON
// eslint-disable-next-line no-unused-vars
export const errorHandler = (err, req, res, next) => {
  let statusCode = err.statusCode || err.status || 500;
  let message = err.message || 'Internal server error';
  let details = err.details;

  // Mongoose schema validation failed
  if (err.name === 'ValidationError') {
    statusCode = 400;
    message = 'Validation failed';
    details = Object.fromEntries(Object.entries(err.errors).map(([field, e]) => [field, e.message]));
  }

  // Invalid MongoDB ObjectId (e.g. /products/abc)
  if (err.name === 'CastError') {
    statusCode = 400;
    message = `Invalid value for ${err.path}`;
  }

  // Duplicate unique field (e.g. email already registered)
  if (err.code === 11000) {
    statusCode = 409;
    message = `A record with this ${Object.keys(err.keyValue || {}).join(', ') || 'value'} already exists`;
  }

  // Malformed JSON body
  if (err.type === 'entity.parse.failed') {
    statusCode = 400;
    message = 'Request body is not valid JSON';
  }

  // Image upload problems (file too large, too many files, wrong field name)
  if (err.name === 'MulterError') {
    statusCode = 400;
    message =
      {
        LIMIT_FILE_SIZE: 'Each image must be 2 MB or smaller',
        LIMIT_FILE_COUNT: 'Too many images uploaded at once',
        LIMIT_UNEXPECTED_FILE: 'Too many images, or an unexpected file field',
      }[err.code] || 'Image upload failed';
  }

  // Unexpected errors: log the details on the server, but never send internals to the client.
  // (Errors marked "expose" already carry a safe, customer-friendly message, e.g. "the AI stylist is busy".)
  if (statusCode >= 500 && !err.expose) {
    console.error(err);
    message = 'Internal server error';
  }

  res.status(statusCode).json({
    success: false,
    message,
    ...(details ? { errors: details } : {}),
  });
};
