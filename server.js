const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path'); 

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'sbreadermultiplayer.html'));
});

// --- PASTE YOUR FULL 200+ QUESTION DATABASE HERE ---
const questions = [
    { cat: "LIFE SCIENCE", type: "Toss-up", q: "What organelle functions to isolate a human cell’s chromosomes from the cytoplasm?", a: "NUCLEUS", letter: "" },
    { cat: "LIFE SCIENCE", type: "Bonus", q: "What is the primary oxygen-carrying protein found in red blood cells?", a: "HEMOGLOBIN", letter: "" },
    { cat: "PHYSICAL SCIENCE", type: "Toss-up", q: "What physical state of matter is intermediate between a solid and gas?", a: "LIQUID", letter: "" },
    { cat: "PHYSICAL SCIENCE", type: "Bonus", q: "Which of the following BEST describes the term static: W) stationary X) low Y) constant Z) used", a: "STATIONARY", letter: "W" },
];

let players = {}; 
let scores = { A: 0, B: 0 };
let lockedTeams = []; 
let game = {
    state: 'lobby', 
    currentQ: null,
    words: [],
    wordIndex: 0,
    buzzedPlayer: null,
    isInterrupt: false,
    activeTeam: null, 
    timeLeft: 0,
    qCount: 0
};

const MAX_QUESTIONS = 23;
let timers = { reader: null, countdown: null };

function getOpposingTeam(team) { return team === 'A' ? 'B' : 'A'; }

// The Smart Evaluator
function getLevenshteinDistance(a, b) {
    const matrix = [];
    for (let i = 0; i <= b.length; i++) matrix[i] = [i];
    for (let j = 0; j <= a.length; j++) matrix[0][j] = j;
    for (let i = 1; i <= b.length; i++) {
        for (let j = 1; j <= a.length; j++) {
            if (b.charAt(i - 1) === a.charAt(j - 1)) matrix[i][j] = matrix[i - 1][j - 1];
            else matrix[i][j] = Math.min(matrix[i - 1][j - 1] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j] + 1);
        }
    }
    return matrix[b.length][a.length];
}

function checkAnswer(userVal, correctWord, letter) {
    userVal = userVal.toLowerCase().trim();
    correctWord = correctWord.toLowerCase().trim();
    let correctLetter = letter ? letter.toLowerCase().trim() : "";

    if (userVal === "") return false;

    if (correctLetter !== "") {
        if (userVal === correctLetter || userVal === correctLetter + ")" || userVal === correctLetter + ".)") return true;
        if (userVal === correctWord) return true;
        if (getLevenshteinDistance(userVal, correctWord) <= Math.floor(correctWord.length * 0.15)) return true;
        return false;
    }

    if (userVal === correctWord) return true;

    const tolerance = Math.floor(correctWord.length * 0.20); 
    if (getLevenshteinDistance(userVal, correctWord) <= tolerance && userVal.length > 2) return true;

    const numMap = {"one":"1", "two":"2", "three":"3", "four":"4", "five":"5", "six":"6", "seven":"7", "eight":"8", "nine":"9", "ten":"10"};
    let uNorm = userVal.split(' ').map(w => numMap[w] || w).join(' ');
    let cNorm = correctWord.split(' ').map(w => numMap[w] || w).join(' ');

    let cNums = cNorm.match(/\d+/g);
    let uNums = uNorm.match(/\d+/g);
    if (cNums && uNums && cNums.length === uNums.length) {
        cNums.sort(); uNums.sort();
        if (cNums.join(',') === uNums.join(',')) return true;
    }

    let normCorrect = correctWord.replace(/ and /g, ';').replace(/&/g, ';').replace(/,/g, ';');
    let cParts = normCorrect.split(';').map(s => s.trim()).filter(s => s.length > 0);
    
    if (cParts.length > 1) {
        let allPartsFound = cParts.every(part => {
            let coreWords = part.split(' ').filter(w => !['a','an','the','moon','is','are'].includes(w));
            return coreWords.some(cw => userVal.includes(cw));
        });
        if (allPartsFound) return true;
    }

    if (userVal.length >= 3 && correctWord.includes(userVal)) {
        let userParts = userVal.split(" ");
        let correctParts = correctWord.split(" ");
        let isAbbrev = userParts.every(up => correctParts.some(cp => cp.startsWith(up)));
        if (isAbbrev) return true;
    }

    return false;
}

function broadcastState() {
    io.emit('updateState', { players, scores, game, lockedTeams });
}

function stopTimers() {
    clearInterval(timers.reader);
    clearInterval(timers.countdown);
}

function startCountdown(seconds, callback) {
    stopTimers();
    game.timeLeft = seconds;
    io.emit('timerUpdate', game.timeLeft);
    timers.countdown = setInterval(() => {
        game.timeLeft -= 0.1;
        io.emit('timerUpdate', Math.max(0, game.timeLeft).toFixed(1));
        if (game.timeLeft <= 0) {
            stopTimers();
            callback();
        }
    }, 100);
}

function nextQuestion() {
    stopTimers();
    lockedTeams = [];
    game.buzzedPlayer = null;

    if (game.qCount >= MAX_QUESTIONS) {
        game.state = 'lobby';
        io.emit('gameOver', { scores });
        io.emit('log', `Match over! Final Scores - Team A: ${scores.A}, Team B: ${scores.B}`);
        return;
    }

    let available = questions.filter(q => q.type === "Toss-up");
    game.currentQ = available[Math.floor(Math.random() * available.length)];
    game.words = game.currentQ.q.split(" ");
    game.wordIndex = 0;
    game.state = 'reading';
    game.qCount++;
    
    io.emit('clearBoard'); 
    io.emit('log', `--- Question ${game.qCount}/${MAX_QUESTIONS}: ${game.currentQ.cat} Toss-up ---`);
    broadcastState();

    timers.reader = setInterval(() => {
        if (game.wordIndex < game.words.length) {
            io.emit('word', game.words[game.wordIndex]);
            game.wordIndex++;
        } else {
            clearInterval(timers.reader);
            game.state = 'waiting';
            startCountdown(5, () => handleTimeout());
        }
    }, 200);
}

function startBonus(team) {
    game.state = 'bonus';
    game.activeTeam = team;
    let available = questions.filter(q => q.type === "Bonus" && q.cat === game.currentQ.cat);
    if(available.length === 0) available = questions.filter(q => q.type === "Bonus");
    game.currentQ = available[Math.floor(Math.random() * available.length)];
    game.words = game.currentQ.q.split(" ");
    game.wordIndex = 0;
    
    io.emit('clearBoard');
    io.emit('log', `*** BONUS FOR TEAM ${team} ***`);
    broadcastState();

    timers.reader = setInterval(() => {
        if (game.wordIndex < game.words.length) {
            io.emit('word', game.words[game.wordIndex]);
            game.wordIndex++;
        } else {
            clearInterval(timers.reader);
            startCountdown(20, () => finishQuestion(false, "Time's up on Bonus.", "TIME!"));
        }
    }, 200);
}

function handleTimeout() {
    stopTimers();
    io.emit('log', `Time!`);
    io.emit('judgment', { isCorrect: false, text: "TIME!" });
    io.emit('revealAnswer', `ANSWER: ${game.currentQ.letter ? game.currentQ.letter + ') ' : ''}${game.currentQ.a}`);
    broadcastState();
    setTimeout(nextQuestion, 3000);
}

function finishQuestion(isCorrect, msg, visualMsg) {
    stopTimers();
    io.emit('log', msg);
    
    if (visualMsg) {
        io.emit('judgment', { isCorrect: isCorrect, text: visualMsg });
    }

    let isQuestionDead = isCorrect || lockedTeams.length >= 2 || game.state === 'bonus';
    if (isQuestionDead) {
        io.emit('revealAnswer', `ANSWER: ${game.currentQ.letter ? game.currentQ.letter + ') ' : ''}${game.currentQ.a}`);
    }
    
    broadcastState();

    if (game.state === 'buzzing' && isCorrect) {
        let winningTeam = players[game.buzzedPlayer] ? players[game.buzzedPlayer].team : 'A';
        setTimeout(() => startBonus(winningTeam), 2500);

    } else if (game.state === 'buzzing' && !isCorrect && game.isInterrupt && lockedTeams.length < 2) {
        game.state = 'reading';
        game.buzzedPlayer = null;
        timers.reader = setInterval(() => {
            if (game.wordIndex < game.words.length) {
                io.emit('word', game.words[game.wordIndex]);
                game.wordIndex++;
            } else {
                clearInterval(timers.reader);
                game.state = 'waiting';
                startCountdown(5, () => handleTimeout());
            }
        }, 200);

    } else if (game.state === 'buzzing' && !isCorrect && lockedTeams.length < 2) {
         game.state = 'waiting';
         game.buzzedPlayer = null;
         startCountdown(5, () => handleTimeout());

    } else {
        setTimeout(nextQuestion, 3000);
    }
}

io.on('connection', (socket) => {
    
    // --- SMART CAPTAIN ASSIGNMENT ---
    socket.on('join', ({ name, team, reqCaptain }) => {
        // Check if team already has a captain
        let teamMembers = Object.keys(players).filter(id => players[id].team === team);
        let hasCaptain = teamMembers.some(id => players[id].isCaptain);
        
        // They become captain if there is NO captain currently (fulfills both "only person" and "requested" rules)
        let isCap = !hasCaptain;
        
        players[socket.id] = { name, team, isCaptain: isCap };
        io.emit('log', `${name} joined Team ${team}${isCap ? ' as Captain' : ''}.`);
        broadcastState();
    });

    socket.on('startGame', () => {
        game.qCount = 0;
        scores = { A: 0, B: 0 };
        lockedTeams = [];
        io.emit('log', `Game Started!`);
        nextQuestion();
    });

    // --- CAPTAIN DISCONNECT FALLBACK ---
    socket.on('disconnect', () => {
        if(players[socket.id]) {
            let p = players[socket.id];
            io.emit('log', `${p.name} disconnected.`);
            delete players[socket.id];
            
            // If the person who left was the captain, immediately pick someone else on that team
            if (p.isCaptain) {
                let teamMembers = Object.keys(players).filter(id => players[id].team === p.team);
                if (teamMembers.length > 0) {
                    let newCapId = teamMembers[Math.floor(Math.random() * teamMembers.length)];
                    players[newCapId].isCaptain = true;
                    io.emit('log', `>>> ${players[newCapId].name} has been promoted to Captain of Team ${p.team}! <<<`);
                }
            }
            broadcastState();
        }
    });

    socket.on('buzz', () => {
        let p = players[socket.id];
        if (!p || game.state === 'bonus' || lockedTeams.includes(p.team)) return;
        if (game.state === 'reading' || game.state === 'waiting') {
            stopTimers();
            game.state = 'buzzing';
            game.buzzedPlayer = socket.id;
            game.isInterrupt = (game.wordIndex < game.words.length);
            io.emit('log', `>>> ${p.name} (Team ${p.team}) BUZZED! <<<`);
            broadcastState();
            startCountdown(5, () => {
                lockedTeams.push(p.team);
                finishQuestion(false, `${p.name} timed out.`, "TIME!");
            });
        }
    });

    socket.on('typing', (val) => {
        if (game.buzzedPlayer === socket.id || (game.state === 'bonus' && players[socket.id].isCaptain)) {
            io.emit('liveType', { name: players[socket.id].name, text: val });
        }
    });

    socket.on('submitAnswer', (ans) => {
        let p = players[socket.id];
        if (!p) return;

        if (game.state === 'buzzing' && game.buzzedPlayer !== socket.id) return;
        if (game.state === 'bonus' && (!p.isCaptain || p.team !== game.activeTeam)) return;

        stopTimers();
        let isCorrect = checkAnswer(ans, game.currentQ.a, game.currentQ.letter);
        
        if (isCorrect) {
            let pts = game.state === 'bonus' ? 10 : 4;
            scores[p.team] += pts;
            finishQuestion(true, `${p.name} answered CORRECTLY! (+${pts} pts)`, `CORRECT! +${pts}`);
        } else {
            lockedTeams.push(p.team);
            if (game.state === 'buzzing' && game.isInterrupt) {
                let oppTeam = getOpposingTeam(p.team);
                scores[oppTeam] += 4;
                finishQuestion(false, `${p.name} INCORRECT INTERRUPT! (4 pts to Team ${oppTeam})`, "INCORRECT INTERRUPT!");
            } else {
                finishQuestion(false, `${p.name} answered incorrectly.`, "INCORRECT!");
            }
        }
    });

    // --- REVERTED TO TEAM CHAT ONLY ---
    socket.on('chatMessage', (msg) => {
        let p = players[socket.id];
        if (!p) return;
        Object.keys(players).forEach(id => {
            if (players[id].team === p.team) {
                io.to(id).emit('chatReceive', { name: p.name, msg });
            }
        });
    });
});

// --- DEPLOYMENT PORT FIX ---
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Multiplayer SciBowl running on port ${PORT}`);
});