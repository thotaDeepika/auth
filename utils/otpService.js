const redisClient = require('./redisClient');

// Generate 6-digit OTP
function generateOTP() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// Store OTP in Redis
async function storeOTP(email, otp) {
  const key = `otp:${email}`;
  const ttl = parseInt(process.env.OTP_EXPIRY) || 120;
  
  await redisClient.setEx(key, ttl, otp);
  console.log(`OTP stored for ${email}: ${otp} (expires in ${ttl}s)`);
}

// Verify OTP
async function verifyOTP(email, userOTP) {
  const key = `otp:${email}`;
  const storedOTP = await redisClient.get(key);
  
  if (!storedOTP) {
    return { success: false, message: 'OTP expired or not found' };
  }
  
  if (storedOTP === userOTP) {
    // Delete OTP after successful verification
    await redisClient.del(key);
    return { success: true, message: 'OTP verified successfully' };
  }
  
  return { success: false, message: 'Invalid OTP' };
}

module.exports = { generateOTP, storeOTP, verifyOTP };