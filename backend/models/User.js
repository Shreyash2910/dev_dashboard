const mongoose = require('mongoose');

const UserSchema = new mongoose.Schema({
    githubUsername: { type: String, required: true, unique: true },
    leetcodeUsername: { type: String },
    totalXP: { type: Number, default: 0 },
    streak: { type: Number, default: 0 },
    lastActivity: { type: Date },
    topLanguages: { type: Array },
    followers: { type: Number, default: 0 },
    // 🔥 LeetCode ka detailed data save karne ke liye schema
    leetcodeData: {
        totalSolved: { type: Number, default: 0 },
        easy: { type: Number, default: 0 },
        medium: { type: Number, default: 0 },
        hard: { type: Number, default: 0 },
        streak: { type: Number, default: 0 }
    }
});

module.exports = mongoose.model('User', UserSchema);