const redisClient = require('./redisClient');
const crypto = require('crypto');

// Generate unique user ID
function generateUserId() {
  return crypto.randomBytes(16).toString('hex');
}

// Create or update user
async function createOrUpdateUser(email) {
  const userKey = `user:email:${email}`;
  
  // Check if user exists
  const exists = await redisClient.exists(userKey);
  
  if (exists) {
    // User exists - update login info
    const userId = await redisClient.hGet(userKey, 'userId');
    const loginCount = parseInt(await redisClient.hGet(userKey, 'loginCount')) || 0;
    
    await redisClient.hSet(userKey, {
      lastLogin: new Date().toISOString(),
      loginCount: (loginCount + 1).toString()
    });
    
    console.log(`✅ User updated: ${email} (Login #${loginCount + 1})`);
    
    return await getUserByEmail(email);
  } else {
    // New user - create
    const userId = generateUserId();
    const now = new Date().toISOString();
    
    await redisClient.hSet(userKey, {
      userId,
      email,
      name: '',
      phone: '',
      createdAt: now,
      lastLogin: now,
      loginCount: '1'
    });
    
    // Create reverse lookup: userId -> email
    await redisClient.set(`user:id:${userId}`, email);
    
    console.log(`✅ New user created: ${email}`);
    
    return await getUserByEmail(email);
  }
}

// Get user by email
async function getUserByEmail(email) {
  const userKey = `user:email:${email}`;
  const userData = await redisClient.hGetAll(userKey);
  
  if (Object.keys(userData).length === 0) {
    return null;
  }
  
  return {
    userId: userData.userId,
    email: userData.email,
    name: userData.name || '',
    phone: userData.phone || '',
    createdAt: new Date(userData.createdAt),
    lastLogin: new Date(userData.lastLogin),
    loginCount: parseInt(userData.loginCount)
  };
}

// Get user by ID
async function getUserById(userId) {
  const email = await redisClient.get(`user:id:${userId}`);
  if (!email) return null;
  
  return await getUserByEmail(email);
}

// Update user profile
async function updateUserProfile(email, updates) {
  const userKey = `user:email:${email}`;
  
  const updateData = {};
  if (updates.name !== undefined) updateData.name = updates.name;
  if (updates.phone !== undefined) updateData.phone = updates.phone;
  
  if (Object.keys(updateData).length > 0) {
    await redisClient.hSet(userKey, updateData);
    console.log(`✅ Profile updated: ${email}`);
  }
  
  return await getUserByEmail(email);
}

// Create session
async function createSession(userId, email) {
  const sessionId = crypto.randomBytes(32).toString('hex');
  const sessionData = {
    userId,
    email,
    loginTime: new Date().toISOString()
  };
  
  // Store session with 1 hour expiry
  await redisClient.setEx(`session:${sessionId}`, 3600, JSON.stringify(sessionData));
  
  console.log(`✅ Session created: ${email} (${sessionId.substring(0, 8)}...)`);
  
  return sessionId;
}

// Get session
async function getSession(sessionId) {
  const sessionData = await redisClient.get(`session:${sessionId}`);
  
  if (!sessionData) {
    return null;
  }
  
  return JSON.parse(sessionData);
}

// Delete session (logout)
async function deleteSession(sessionId) {
  await redisClient.del(`session:${sessionId}`);
  console.log(`✅ Session deleted: ${sessionId.substring(0, 8)}...`);
}

// Get all users (for admin/debugging)
async function getAllUsers() {
  const keys = await redisClient.keys('user:email:*');
  const users = [];
  
  for (const key of keys) {
    const email = key.replace('user:email:', '');
    const user = await getUserByEmail(email);
    if (user) users.push(user);
  }
  
  return users;
}

module.exports = {
  createOrUpdateUser,
  getUserByEmail,
  getUserById,
  updateUserProfile,
  createSession,
  getSession,
  deleteSession,
  getAllUsers
};