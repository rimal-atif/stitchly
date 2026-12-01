import mongoose from 'mongoose';

const DB_STATES = ['disconnected', 'connected', 'connecting', 'disconnecting'];

// GET /api/health
export const getHealth = (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Boutique backend is running',
    environment: process.env.NODE_ENV || 'development',
    database: DB_STATES[mongoose.connection.readyState] || 'unknown',
    timestamp: new Date().toISOString(),
  });
};
