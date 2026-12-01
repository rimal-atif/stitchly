import jwt from 'jsonwebtoken';

// Creates a signed JWT containing the user's id and role.
const generateToken = (user) =>
  jwt.sign({ id: user._id.toString(), role: user.role }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '1d',
  });

export default generateToken;
