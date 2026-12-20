import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { validateProfileInput } from '../utils/validators.js';

/*
 * The customer's own profile: name, phone and the one saved delivery address. The account page and the WhatsApp
 * assistant both write it here, with the same validation, so an address saved in one place is offered in the other.
 * E-mail, role and password cannot be changed here. Placed orders keep their own copy of the address.
 */
export const updateProfile = async (userId, body) => {
  const { errors, data } = validateProfileInput(body);
  if (Object.keys(errors).length > 0) throw new ApiError(400, 'Please correct the highlighted fields', errors);
  return User.findByIdAndUpdate(
    userId,
    { $set: { name: data.name, phone: data.phone, address: data.address } },
    { returnDocument: 'after', runValidators: true }
  );
};
