const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const path = require('path');

// Redis Services
const { generateOTP, storeOTP, verifyOTP } = require('./utils/otpService');
const { sendOTP } = require('./utils/emailService');
const { checkRateLimit } = require('./utils/rateLimiter');
const redisClient = require('./utils/redisClient');

// User Service (Pure Redis)
const {
  createOrUpdateUser,
  getUserByEmail,
  getUserById,
  updateUserProfile,
  createSession,
  getSession,
  deleteSession
} = require('./utils/userService');

// Auction Service (Pure Redis)
const {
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
} = require('./utils/auctionService');

const app = express();
const server = http.createServer(app);
const io = socketIo(server);

app.use(express.json());
app.use(express.static('public'));

// Enable Redis Keyspace Notifications for TTL expiry
redisClient.configSet('notify-keyspace-events', 'Ex');

// Listen for auction expiry events
const subscriber = redisClient.duplicate();
subscriber.connect().then(() => {
  subscriber.subscribe('__keyevent@0__:expired', async (expiredKey) => {
    if (expiredKey.startsWith('auction:timer:')) {
      const itemId = expiredKey.split(':')[2];
      console.log(`🏁 Auction ended: ${itemId}`);
      
      // Get winner
      const winner = await getTopBid(itemId);
      
      // Update auction status
      await updateAuctionItem(itemId, {
        status: 'completed',
        winnerId: winner ? winner.userId : '',
        winnerEmail: winner ? winner.userEmail : ''
      });
      
      // Notify all clients
      io.to(`auction:${itemId}`).emit('auction-ended', {
        itemId,
        winner: winner ? {
          email: winner.userEmail,
          bidAmount: winner.bidAmount
        } : null
      });
    }
  });
});

// ==================== AUTH ROUTES ====================

// Send OTP
app.post('/api/send-otp', async (req, res) => {
  try {
    const { email } = req.body;
    
    if (!email) {
      return res.status(400).json({ message: 'Email is required' });
    }
    
    // Rate limiting
    const rateCheck = await checkRateLimit(email);
    if (!rateCheck.allowed) {
      return res.status(429).json({ success: false, message: rateCheck.message });
    }
    
    const otp = generateOTP();
    await storeOTP(email, otp);
    await sendOTP(email, otp);
    
    res.json({ success: true, message: 'OTP sent successfully' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Failed to send OTP' });
  }
});

// Verify OTP
app.post('/api/verify-otp', async (req, res) => {
  try {
    const { email, otp } = req.body;
    
    if (!email || !otp) {
      return res.status(400).json({ message: 'Email and OTP are required' });
    }
    
    const result = await verifyOTP(email, otp);
    
    if (result.success) {
      // Create or update user in Redis
      const user = await createOrUpdateUser(email);
      
      // Create session in Redis
      const sessionId = await createSession(user.userId, user.email);
      
      res.json({ 
        success: true, 
        message: result.message,
        sessionId: sessionId,
        user: {
          email: user.email,
          name: user.name,
          loginCount: user.loginCount
        }
      });
    } else {
      res.status(400).json(result);
    }
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Verification failed' });
  }
});

// Get user data
app.get('/api/user-data', async (req, res) => {
  try {
    const { session } = req.query;
    
    if (!session) {
      return res.json({ success: false, message: 'No session provided' });
    }
    
    // Get session from Redis
    const sessionData = await getSession(session);
    
    if (!sessionData) {
      return res.json({ success: false, message: 'Session expired' });
    }
    
    // Get user from Redis
    const user = await getUserById(sessionData.userId);
    
    if (!user) {
      return res.json({ success: false, message: 'User not found' });
    }
    
    res.json({
      success: true,
      user: {
        email: user.email,
        name: user.name,
        phone: user.phone,
        createdAt: user.createdAt,
        lastLogin: user.lastLogin,
        loginCount: user.loginCount
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// Update profile
app.post('/api/update-profile', async (req, res) => {
  try {
    const { sessionId, name, phone } = req.body;
    
    // Verify session
    const sessionData = await getSession(sessionId);
    
    if (!sessionData) {
      return res.status(401).json({ success: false, message: 'Session expired' });
    }
    
    // Update user profile
    const user = await updateUserProfile(sessionData.email, { name, phone });
    
    res.json({ success: true, user });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Update failed' });
  }
});

// Logout
app.post('/api/logout', async (req, res) => {
  try {
    const { sessionId } = req.body;
    await deleteSession(sessionId);
    res.json({ success: true, message: 'Logged out successfully' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Logout failed' });
  }
});

// ==================== AUCTION ROUTES ====================

// Get all active auctions
app.get('/api/auctions', async (req, res) => {
  try {
    const auctions = await getAllActiveAuctions();
    res.json({ success: true, auctions });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Failed to fetch auctions' });
  }
});

// Get specific auction
app.get('/api/auction/:id', async (req, res) => {
  try {
    const { id } = req.params;
    
    const auction = await getAuctionItem(id);
    
    if (!auction) {
      return res.status(404).json({ success: false, message: 'Auction not found' });
    }
    
    const leaderboard = await getLeaderboard(id, 10);
    const remainingTime = await getRemainingTime(id);
    const isActive = await isAuctionActive(id);
    
    res.json({
      success: true,
      auction: {
        ...auction,
        remainingTime,
        isActive,
        leaderboard
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Failed to fetch auction' });
  }
});

// Place bid
app.post('/api/bid', async (req, res) => {
  try {
    const { sessionId, itemId, bidAmount } = req.body;
    
    // Verify session
    const sessionData = await getSession(sessionId);
    if (!sessionData) {
      return res.status(401).json({ success: false, message: 'Session expired' });
    }
    
    const { userId, email } = sessionData;
    
    // Check if auction is active
    const isActive = await isAuctionActive(itemId);
    if (!isActive) {
      return res.status(400).json({ success: false, message: 'Auction has ended' });
    }
    
    // Get current top bid
    const topBid = await getTopBid(itemId);
    const auction = await getAuctionItem(itemId);
    const minBid = topBid ? topBid.bidAmount + 1 : auction.startingPrice;
    
    if (bidAmount <= minBid) {
      return res.status(400).json({ 
        success: false, 
        message: `Bid must be greater than $${minBid}` 
      });
    }
    
    // Place bid
    await placeBid(itemId, userId, email, bidAmount);
    
    // Broadcast to all clients
    io.to(`auction:${itemId}`).emit('new-bid', {
      userId,
      userEmail: email,
      bidAmount,
      timestamp: Date.now()
    });
    
    res.json({ success: true, message: 'Bid placed successfully', bidAmount });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Failed to place bid' });
  }
});

// ==================== SEED DATA ====================

app.post('/api/seed-auctions', async (req, res) => {
  try {
    // Clear existing auctions
    const existingIds = await redisClient.sMembers('auction:active');
    for (const id of existingIds) {
      await deleteAuction(id);
    }
    
    const sampleAuctions = [
      {
        title: 'Vintage Rolex Watch',
        description: 'Authentic 1960s Rolex Submariner in excellent condition',
        imageUrl: 'https://images.unsplash.com/photo-1523170335258-f5ed11844a49?w=400',
        startingPrice: 5000,
        currentPrice: 5000,
        endTime: new Date(Date.now() + 5 * 60 * 1000) // 5 minutes
      },
      {
        title: 'MacBook Pro M3 Max',
        description: 'Brand new MacBook Pro with M3 Max chip, 64GB RAM',
        imageUrl: 'https://images.unsplash.com/photo-1517336714731-489689fd1ca8?w=400',
        startingPrice: 2000,
        currentPrice: 2000,
        endTime: new Date(Date.now() + 10 * 60 * 1000) // 10 minutes
      },
      {
        title: 'Limited Edition Sneakers',
        description: 'Nike Air Jordan 1 Retro High OG - Size 10',
        imageUrl: 'https://images.unsplash.com/photo-1542291026-7eec264c27ff?w=400',
        startingPrice: 300,
        currentPrice: 300,
        endTime: new Date(Date.now() + 15 * 60 * 1000) // 15 minutes
      }
    ];
    
    const createdIds = [];
    for (const auction of sampleAuctions) {
      const id = await createAuctionItem(auction);
      createdIds.push(id);
    }
    
    res.json({ 
      success: true, 
      message: 'Sample auctions created', 
      count: createdIds.length,
      auctionIds: createdIds
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Failed to seed data' });
  }
});

// Clear all auctions (for testing)
app.post('/api/clear-auctions', async (req, res) => {
  try {
    const activeIds = await redisClient.sMembers('auction:active');
    const completedIds = await redisClient.sMembers('auction:completed');
    
    for (const id of [...activeIds, ...completedIds]) {
      await deleteAuction(id);
    }
    
    res.json({ 
      success: true, 
      message: 'All auctions cleared',
      cleared: activeIds.length + completedIds.length
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ success: false, message: 'Failed to clear auctions' });
  }
});

// ==================== SOCKET.IO ====================

io.on('connection', (socket) => {
  console.log('✅ Client connected:', socket.id);
  
  // Join auction room
  socket.on('join-auction', (itemId) => {
    socket.join(`auction:${itemId}`);
    console.log(`User joined auction room: ${itemId}`);
  });
  
  // Leave auction room
  socket.on('leave-auction', (itemId) => {
    socket.leave(`auction:${itemId}`);
    console.log(`User left auction room: ${itemId}`);
  });
  
  socket.on('disconnect', () => {
    console.log('❌ Client disconnected:', socket.id);
  });
});

// ==================== START SERVER ====================

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════════╗
║  🚀 PURE REDIS AUCTION PLATFORM RUNNING   ║
╠════════════════════════════════════════════╣
║  Server: http://localhost:${PORT}           ║
║  Status: 100% Redis (No MongoDB!)         ║
║  Features:                                 ║
║    ✅ OTP Authentication                   ║
║    ✅ Session Management                   ║
║    ✅ Real-Time Bidding                    ║
║    ✅ Live Leaderboards                    ║
║    ✅ Auto-Expiring Auctions               ║
╚════════════════════════════════════════════╝
  `);
});