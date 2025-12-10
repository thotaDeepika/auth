const redisClient = require('./redisClient');
const crypto = require('crypto');

// Generate unique auction ID
function generateAuctionId() {
  return crypto.randomBytes(12).toString('hex');
}

// Create auction item
async function createAuctionItem(itemData) {
  const itemId = generateAuctionId();
  const now = new Date().toISOString();
  
  const auctionData = {
    id: itemId,
    title: itemData.title,
    description: itemData.description,
    imageUrl: itemData.imageUrl || 'https://via.placeholder.com/400x300?text=Auction+Item',
    startingPrice: itemData.startingPrice.toString(),
    currentPrice: itemData.currentPrice.toString(),
    endTime: itemData.endTime.toISOString(),
    status: 'active',
    winnerId: '',
    winnerEmail: '',
    createdAt: now
  };
  
  // Store auction in Redis Hash
  const key = `auction:item:${itemId}`;
  await redisClient.hSet(key, auctionData);
  
  // Add to active auctions set
  await redisClient.sAdd('auction:active', itemId);
  
  // Set TTL timer for auction expiry
  const durationInSeconds = Math.floor((new Date(itemData.endTime) - Date.now()) / 1000);
  await setAuctionTimer(itemId, durationInSeconds);
  
  console.log(`✅ Auction created: ${itemId} - ${itemData.title}`);
  
  return itemId;
}

// Get auction by ID
async function getAuctionItem(itemId) {
  const key = `auction:item:${itemId}`;
  const data = await redisClient.hGetAll(key);
  
  if (Object.keys(data).length === 0) {
    return null;
  }
  
  return {
    id: data.id,
    title: data.title,
    description: data.description,
    imageUrl: data.imageUrl,
    startingPrice: parseFloat(data.startingPrice),
    currentPrice: parseFloat(data.currentPrice),
    endTime: new Date(data.endTime),
    status: data.status,
    winnerId: data.winnerId || null,
    winnerEmail: data.winnerEmail || null,
    createdAt: new Date(data.createdAt)
  };
}

// Get all active auctions
async function getAllActiveAuctions() {
  const itemIds = await redisClient.sMembers('auction:active');
  const auctions = [];
  
  for (const itemId of itemIds) {
    const auction = await getAuctionItem(itemId);
    if (auction && auction.status === 'active') {
      const remainingTime = await getRemainingTime(itemId);
      auctions.push({
        ...auction,
        remainingTime
      });
    }
  }
  
  // Sort by end time (soonest first)
  auctions.sort((a, b) => a.endTime - b.endTime);
  
  return auctions;
}

// Update auction (price, status, winner)
async function updateAuctionItem(itemId, updates) {
  const key = `auction:item:${itemId}`;
  
  const updateData = {};
  if (updates.currentPrice !== undefined) {
    updateData.currentPrice = updates.currentPrice.toString();
  }
  if (updates.status !== undefined) {
    updateData.status = updates.status;
  }
  if (updates.winnerId !== undefined) {
    updateData.winnerId = updates.winnerId;
  }
  if (updates.winnerEmail !== undefined) {
    updateData.winnerEmail = updates.winnerEmail;
  }
  
  if (Object.keys(updateData).length > 0) {
    await redisClient.hSet(key, updateData);
  }
  
  // If completed, remove from active set
  if (updates.status === 'completed') {
    await redisClient.sRem('auction:active', itemId);
    await redisClient.sAdd('auction:completed', itemId);
  }
  
  return await getAuctionItem(itemId);
}

// Place bid in leaderboard (Sorted Set)
async function placeBid(itemId, userId, userEmail, bidAmount) {
  const leaderboardKey = `leaderboard:${itemId}`;
  
  // Store bid with score (bid amount)
  await redisClient.zAdd(leaderboardKey, {
    score: bidAmount,
    value: JSON.stringify({ userId, userEmail, bidAmount, timestamp: Date.now() })
  });
  
  console.log(`✅ Bid placed: ${userEmail} - $${bidAmount} on item ${itemId}`);
  
  // Update current price in auction
  await updateAuctionItem(itemId, { currentPrice: bidAmount });
  
  // Get current highest bid
  const topBid = await getTopBid(itemId);
  return topBid;
}

// Get top N bidders (leaderboard)
async function getLeaderboard(itemId, limit = 10) {
  const leaderboardKey = `leaderboard:${itemId}`;
  
  // Get top bidders (highest to lowest)
  const bids = await redisClient.zRangeWithScores(leaderboardKey, 0, limit - 1, { REV: true });
  
  return bids.map((bid, index) => {
    const data = JSON.parse(bid.value);
    return {
      rank: index + 1,
      userId: data.userId,
      userEmail: data.userEmail,
      bidAmount: bid.score,
      timestamp: data.timestamp
    };
  });
}

// Get top bid
async function getTopBid(itemId) {
  const leaderboard = await getLeaderboard(itemId, 1);
  return leaderboard[0] || null;
}

// Set auction expiry timer (TTL)
async function setAuctionTimer(itemId, durationInSeconds) {
  const timerKey = `auction:timer:${itemId}`;
  await redisClient.setEx(timerKey, durationInSeconds, 'active');
  console.log(`⏰ Auction timer set: ${itemId} - ${durationInSeconds}s`);
}

// Check if auction is active
async function isAuctionActive(itemId) {
  const timerKey = `auction:timer:${itemId}`;
  const exists = await redisClient.exists(timerKey);
  return exists === 1;
}

// Get remaining time
async function getRemainingTime(itemId) {
  const timerKey = `auction:timer:${itemId}`;
  const ttl = await redisClient.ttl(timerKey);
  return ttl > 0 ? ttl : 0;
}

// Delete auction (for cleanup/testing)
async function deleteAuction(itemId) {
  await redisClient.del(`auction:item:${itemId}`);
  await redisClient.del(`auction:timer:${itemId}`);
  await redisClient.del(`leaderboard:${itemId}`);
  await redisClient.sRem('auction:active', itemId);
  await redisClient.sRem('auction:completed', itemId);
  console.log(`🗑️ Auction deleted: ${itemId}`);
}

module.exports = {
  generateAuctionId,
  createAuctionItem,
  getAuctionItem,
  getAllActiveAuctions,
  updateAuctionItem,
  placeBid,
  getLeaderboard,
  getTopBid,
  setAuctionTimer,
  isAuctionActive,
  getRemainingTime,
  deleteAuction
};