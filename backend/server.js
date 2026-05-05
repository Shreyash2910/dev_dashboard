const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const User = require('./models/User');

const app = express();

// MongoDB Connection
mongoose.connect('mongodb://127.0.0.1:27017/dev-dashboard')
    .then(() => console.log('MongoDB Connected! ✅'))
    .catch(err => console.log('MongoDB Connection Error: ❌', err));

app.use(cors());
app.use(express.json());

// Helper: Calculate Dev Score
const calculateDevScore = (ghXP, lcSolved, ghStreak, lcStreak) => {
    const githubContribution = (ghXP * 2);
    const leetcodeContribution = (lcSolved * 5);
    const streakBonus = (ghStreak + lcStreak) * 20;
    return githubContribution + leetcodeContribution + streakBonus;
};

// 1. Portfolio Fetch Route
app.get('/api/user/:username', async (req, res) => {
    try {
        const { username } = req.params;
        const user = await User.findOne({ githubUsername: username.toLowerCase() });
        if (!user) return res.status(404).json({ error: "Profile not found." });

        const devScore = calculateDevScore(
            user.totalXP || 0,
            user.leetcodeData?.totalSolved || 0,
            user.streak || 0,
            user.leetcodeData?.streak || 0
        );

        res.json({ ...user._doc, devScore });
    } catch (error) {
        res.status(500).json({ error: "Server error" });
    }
});

// 2. GitHub Fetch Route (With Activity Mapping)
app.get('/api/github/:username', async (req, res) => {
    try {
        const { username } = req.params;
        const profileRes = await fetch(`https://api.github.com/users/${username}`);
        if (!profileRes.ok) return res.status(404).json({ error: "User not found" });
        const profileData = await profileRes.json();

        // Activity Mapping for Heatmap
        const eventsRes = await fetch(`https://api.github.com/users/${username}/events`);
        const eventsData = await eventsRes.json();

        const activityMap = {};
        eventsData.forEach(event => {
            if (event.type === "PushEvent") {
                const date = event.created_at.split('T')[0];
                activityMap[date] = (activityMap[date] || 0) + 1;
            }
        });

        const hasCommittedRecently = eventsData.some(event =>
            event.type === "PushEvent" &&
            (new Date() - new Date(event.created_at)) / (1000 * 3600 * 24) <= 1
        );

        const reposRes = await fetch(`https://api.github.com/users/${username}/repos?per_page=100`);
        const reposData = await reposRes.json();
        const languages = {};
        reposData.forEach(repo => { if (repo.language) languages[repo.language] = (languages[repo.language] || 0) + 1; });
        const topLanguages = Object.entries(languages).sort((a, b) => b[1] - a[1]).slice(0, 5).map(lang => ({ name: lang[0], value: lang[1] }));

        const user = await User.findOne({ githubUsername: username.toLowerCase() });
        let currentStreak = user ? user.streak : 0;

        if (hasCommittedRecently) {
            if (user && user.lastActivity) {
                const diff = (new Date() - new Date(user.lastActivity)) / (1000 * 3600 * 24);
                if (diff > 1 && diff <= 2) currentStreak += 1;
                else if (diff > 2) currentStreak = 1;
            } else { currentStreak = 1; }
        } else if (user && (new Date() - new Date(user.lastActivity)) / (1000 * 3600 * 24) > 1) {
            currentStreak = 0;
        }

        const updatedUser = await User.findOneAndUpdate(
            { githubUsername: username.toLowerCase() },
            {
                githubUsername: username.toLowerCase(),
                totalXP: (profileData.public_repos * 5),
                streak: currentStreak,
                followers: profileData.followers,
                lastActivity: hasCommittedRecently ? new Date() : (user ? user.lastActivity : null),
                topLanguages: topLanguages,
                activityCalendar: activityMap // 🔥 Storing activity
            },
            { upsert: true, new: true }
        );

        res.json({
            name: profileData.name,
            username: profileData.login,
            avatar: profileData.avatar_url,
            publicRepos: profileData.public_repos,
            followers: profileData.followers,
            topLanguages: topLanguages,
            streak: updatedUser.streak,
            totalXP: updatedUser.totalXP,
            activityCalendar: activityMap
        });
    } catch (error) { res.status(500).json({ error: "Server error" }); }
});

// 3. LeetCode Fetch Route (With Activity Sync)
app.get('/api/leetcode/:username', async (req, res) => {
    try {
        const { username } = req.params;
        const githubHandle = req.query.githubHandle;

        const query = `query userPublicProfile($username: String!) {
            matchedUser(username: $username) {
                submissionCalendar
                submitStats: submitStatsGlobal { acSubmissionNum { difficulty count } }
            }
        }`;

        const response = await fetch('https://leetcode.com/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Referer': 'https://leetcode.com' },
            body: JSON.stringify({ query, variables: { username } })
        });

        const data = await response.json();
        if (data.errors || !data.data.matchedUser) return res.status(404).json({ error: "User not found" });

        // LeetCode Calendar Parsing
        const lcCalendar = JSON.parse(data.data.matchedUser.submissionCalendar);
        const activityMap = {};
        Object.entries(lcCalendar).forEach(([timestamp, count]) => {
            const date = new Date(parseInt(timestamp) * 1000).toISOString().split('T')[0];
            activityMap[date] = count;
        });

        const timestamps = Object.keys(lcCalendar).map(Number).sort((a, b) => b - a);
        let lcStreak = 0;
        const now = Math.floor(Date.now() / 1000);

        if (timestamps.length > 0 && (now - timestamps[0]) <= 86400 * 2) {
            lcStreak = 1;
            for (let i = 0; i < timestamps.length - 1; i++) {
                if (timestamps[i] - timestamps[i + 1] <= 86400 + 3600) lcStreak++;
                else break;
            }
        }

        const stats = data.data.matchedUser.submitStats.acSubmissionNum;
        const lcData = {
            totalSolved: stats.find(s => s.difficulty === "All")?.count || 0,
            easy: stats.find(s => s.difficulty === "Easy")?.count || 0,
            medium: stats.find(s => s.difficulty === "Medium")?.count || 0,
            hard: stats.find(s => s.difficulty === "Hard")?.count || 0,
            streak: lcStreak
        };

        const targetHandle = githubHandle ? githubHandle.toLowerCase() : username.toLowerCase();

        await User.findOneAndUpdate(
            { githubUsername: targetHandle },
            {
                leetcodeUsername: username.toLowerCase(),
                leetcodeData: lcData,
                // Merging LeetCode activity into the main calendar if needed
                $set: { "activityCalendar": activityMap }
            },
            { upsert: true }
        );

        res.json({ username, ...lcData, activityCalendar: activityMap });
    } catch (error) { res.status(500).json({ error: "Server error" }); }
});

const PORT = 5000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}! 🚀`));