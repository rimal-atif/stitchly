import mongoose from 'mongoose';
import ApiError from '../utils/ApiError.js';

// Rejects requests whose :id (or other param) is not a valid MongoDB ObjectId
const validateObjectId =
  (param = 'id') =>
  (req, res, next) => {
    if (!mongoose.isValidObjectId(req.params[param])) {
      throw new ApiError(400, `Invalid ${param}: "${req.params[param]}"`);
    }
    next();
  };

export default validateObjectId;
