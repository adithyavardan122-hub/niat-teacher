import mongoose from 'mongoose';

const connectDB = async () => {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;

  if (!uri) {
    console.warn('⚠️  MONGO_URI is not defined in environment variables. Running in local fallback mode.');
    return null;
  }

  if (uri.includes('<db_password>') || uri.includes('PASSWORD@')) {
    console.warn('⚠️  Placeholder password detected in MONGO_URI. Replace <db_password> in .env to connect to Atlas.');
    return null;
  }

  try {
    mongoose.set('strictQuery', false);
    const connection = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000,
      family: 4,
    });
    console.log(`✅ MongoDB Connected: ${connection.connection.host}`);
    return connection;
  } catch (error) {
    console.error('❌ MongoDB Error:', error.message);
    if (error.message.includes('whitelist') || error.message.includes('Could not connect to any servers')) {
      console.warn('👉 Fix in MongoDB Atlas: Network Access -> Add IP Address -> Allow Access from Anywhere (0.0.0.0/0).');
    }
    console.warn('ℹ️  Continuing in local fallback storage mode (server-data/students.json) so API stays online.');
    return null;
  }
};

export default connectDB;
