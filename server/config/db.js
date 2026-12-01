import mongoose from 'mongoose';

/**
 * Connects to MongoDB using the MONGO_URI environment variable.
 * Works with a local MongoDB server or a MongoDB Atlas connection string.
 */
const connectDB = async () => {
  const uri = process.env.MONGO_URI;

  if (!uri) {
    console.error('✖ MongoDB: MONGO_URI is not set. Copy server/.env.example to server/.env and fill it in.');
    return false;
  }

  try {
    const conn = await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
    console.log(`✔ MongoDB connected: ${conn.connection.host}/${conn.connection.name}`);
    return true;
  } catch (error) {
    console.error('✖ MongoDB connection failed:', error.message);
    console.error('  Check that MongoDB is running and that MONGO_URI in server/.env is correct.');
    return false;
  }
};

mongoose.connection.on('disconnected', () => {
  console.warn('⚠ MongoDB disconnected');
});

export default connectDB;
