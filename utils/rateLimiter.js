const redisClient = require('./redisClient');

async function checkRateLimit(email) {
  const key = `rate:${email}`;
  const count = await redisClient.get(key);
  
  if (count && parseInt(count) >= 3) {
    return { 
      allowed: false, 
      message: 'Too many requests. Try again in 5 minutes.' 
    };
  }
  
  const newCount = count ? parseInt(count) + 1 : 1;
  await redisClient.setEx(key, 300, newCount.toString()); // 5 min window
  
  return { allowed: true };
}

module.exports = { checkRateLimit };