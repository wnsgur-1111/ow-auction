import platform
if platform.system() != 'Windows':
    import eventlet
    eventlet.monkey_patch()

from flask import Flask, render_template, request, jsonify, session
from flask_socketio import SocketIO, emit
from flask_sqlalchemy import SQLAlchemy
from flask_cors import CORS
from datetime import datetime
import hashlib, os, base64, json

app = Flask(__name__)
app.config['SECRET_KEY'] = os.environ.get('SECRET_KEY', 'ow-auction-dev-secret-change-me')
app.config['SQLALCHEMY_DATABASE_URI'] = os.environ.get('DATABASE_URL', 'sqlite:///ow_auction.db')

from sqlalchemy.pool import NullPool
app.config['SQLALCHEMY_ENGINE_OPTIONS'] = {
    'connect_args': {'check_same_thread': False, 'timeout': 15},
    'poolclass': NullPool,
}
app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False
app.config['MAX_CONTENT_LENGTH'] = 5 * 1024 * 1024  # 5MB

CORS(app)
db = SQLAlchemy(app)
_async_mode = 'eventlet' if platform.system() != 'Windows' else 'threading'
socketio = SocketIO(app, cors_allowed_origins="*", async_mode=_async_mode)

ADMIN_PASSWORDS = {
    "admin1234": "총괄 관리자",
    "didwk1234": "양자",
    "rjsdn1234": "건우",
    "thakd1234": "소망",
    # "비번2": "관리자 이름2",   ← 이런 식으로 줄을 추가하면 관리자를 더 둘 수 있어요
    # "비번3": "관리자 이름3",
}
DISCORD_TOKEN  = ""            # ← 디스코드 봇 토큰 (선택)
DISCORD_GUILD  = ""            # ← 서버 ID (선택)

# ══════════════════════════════════════════════
# DB 모델
# ══════════════════════════════════════════════

class Team(db.Model):
    id         = db.Column(db.Integer, primary_key=True)
    name       = db.Column(db.String(50), nullable=False)
    password   = db.Column(db.String(100), nullable=False)
    budget     = db.Column(db.Integer, default=1000)
    spent      = db.Column(db.Integer, default=0)
    color      = db.Column(db.String(10), default='#4A90E2')
    manager    = db.Column(db.String(50), nullable=False)
    nickname   = db.Column(db.String(50), nullable=True)   # 팀장 커스텀 닉네임
    avatar     = db.Column(db.Text, nullable=True)          # base64 이미지
    ready      = db.Column(db.Boolean, default=False)       # 프로필 설정 완료
    players    = db.relationship('Player', backref='team', lazy=True)

class Player(db.Model):
    id           = db.Column(db.Integer, primary_key=True)
    name         = db.Column(db.String(50), nullable=False)
    battletag    = db.Column(db.String(80), nullable=True)
    role         = db.Column(db.String(20), default='flex')
    tier         = db.Column(db.String(20), default='tier1')
    points       = db.Column(db.Integer, default=0)
    team_id      = db.Column(db.Integer, db.ForeignKey('team.id'), nullable=True)
    slot         = db.Column(db.Integer, nullable=True)     # 팀 슬롯 1~4
    is_auctioned = db.Column(db.Boolean, default=False)
    created_at   = db.Column(db.DateTime, default=datetime.utcnow)

class AuctionLog(db.Model):
    id              = db.Column(db.Integer, primary_key=True)
    player_id       = db.Column(db.Integer, db.ForeignKey('player.id'))
    winning_team_id = db.Column(db.Integer, db.ForeignKey('team.id'), nullable=True)
    final_bid       = db.Column(db.Integer, default=0)
    status          = db.Column(db.String(20), default='pending')
    started_at      = db.Column(db.DateTime)
    ended_at        = db.Column(db.DateTime, nullable=True)

# ══════════════════════════════════════════════
# 현재 경매 상태 (메모리)
# ══════════════════════════════════════════════

AUCTION_TIMER_SECONDS = 15  # 경매 카운트다운 시간(초)

auction = {
    'active': False,
    'player': None,
    'current_bid': 0,
    'current_team': None,
    'timer': AUCTION_TIMER_SECONDS,
    'log_id': None,
    'history': [],
    'timer_token': 0   # 입찰/시작마다 증가시켜 이전 타이머 루프를 무효화
}

# ══════════════════════════════════════════════
# 헬퍼
# ══════════════════════════════════════════════

def hp(pw): return hashlib.sha256(pw.encode()).hexdigest()

def team_dict(t):
    return {
        'id': t.id, 'name': t.name, 'manager': t.manager,
        'nickname': t.nickname or t.manager,
        'avatar': t.avatar, 'ready': t.ready,
        'budget': t.budget, 'spent': t.spent,
        'remaining': t.budget - t.spent, 'color': t.color,
        'players': sorted([{
            'id': p.id, 'name': p.name, 'role': p.role,
            'tier': p.tier, 'points': p.points, 'slot': p.slot
        } for p in t.players], key=lambda x: x['slot'] or 99)
    }

def player_dict(p):
    return {
        'id': p.id, 'name': p.name, 'battletag': p.battletag or '',
        'role': p.role, 'tier': p.tier, 'points': p.points,
        'team_id': p.team_id, 'slot': p.slot,
        'is_auctioned': p.is_auctioned,
        'team_name': p.team.name if p.team else None
    }

def all_teams():  return [team_dict(t) for t in Team.query.order_by(Team.id).all()]
def all_players():return [player_dict(p) for p in Player.query.order_by(Player.tier, Player.name).all()]

def broadcast():
    try:
        socketio.emit('state_update', {
            'teams': all_teams(),
            'players': all_players(),
            'auction': auction
        })
    except Exception as e:
        print(f"[broadcast 오류] {e}")

# ══════════════════════════════════════════════
# 페이지 라우트
# ══════════════════════════════════════════════

@app.route('/')
def index():       return render_template('index.html')

@app.route('/admin')
def admin_page():  return render_template('admin.html')

# ══════════════════════════════════════════════
# 팀 API
# ══════════════════════════════════════════════

@app.route('/api/teams', methods=['GET'])
def get_teams():
    return jsonify(all_teams())

@app.route('/api/teams/public', methods=['GET'])
def teams_public():
    teams = Team.query.all()
    return jsonify([{'id': t.id, 'name': t.name, 'color': t.color,
                     'manager': t.manager, 'ready': t.ready,
                     'nickname': t.nickname or t.manager,
                     'avatar': t.avatar} for t in teams])

@app.route('/api/teams', methods=['POST'])
def add_team():
    d = request.json
    if not d.get('name') or not d.get('manager') or not d.get('password'):
        return jsonify({'error': '팀명, 팀장명, 비밀번호 필수'}), 400
    t = Team(name=d['name'], manager=d['manager'],
             password=hp(d['password']),
             budget=int(d.get('budget', 1000)),
             color=d.get('color', '#4A90E2'))
    db.session.add(t); db.session.commit(); broadcast()
    return jsonify({'success': True, 'id': t.id})

@app.route('/api/teams/<int:tid>', methods=['PUT'])
def update_team(tid):
    t = Team.query.get_or_404(tid)
    d = request.json
    for f in ['name','manager','color']:
        if f in d: setattr(t, f, d[f])
    if 'budget' in d: t.budget = int(d['budget'])
    if d.get('password'): t.password = hp(d['password'])
    db.session.commit(); broadcast()
    return jsonify({'success': True})

@app.route('/api/teams/<int:tid>', methods=['DELETE'])
def del_team(tid):
    t = Team.query.get_or_404(tid)
    for p in t.players:
        p.team_id = None; p.slot = None
        p.is_auctioned = False; p.points = 0
    db.session.delete(t); db.session.commit(); broadcast()
    return jsonify({'success': True})

# ══════════════════════════════════════════════
# 팀장 프로필 API
# ══════════════════════════════════════════════

@app.route('/api/admin/login', methods=['POST'])
def admin_login():
    d = request.json
    pw = d.get('password', '')
    if pw in ADMIN_PASSWORDS:
        session['is_admin'] = True
        session['admin_name'] = ADMIN_PASSWORDS[pw]
        return jsonify({'success': True, 'admin_name': ADMIN_PASSWORDS[pw]})
    return jsonify({'error': '비밀번호가 틀렸습니다'}), 401

@app.route('/api/team/login', methods=['POST'])
def team_login():
    d = request.json
    t = Team.query.get(d.get('team_id'))
    if not t or hp(d.get('password','')) != t.password:
        return jsonify({'error': '팀 또는 비밀번호가 틀렸습니다'}), 401
    session['team_id'] = t.id
    return jsonify({'success': True, 'team': team_dict(t)})

@app.route('/api/team/profile', methods=['POST'])
def set_profile():
    tid = session.get('team_id') or request.json.get('team_id')
    t = Team.query.get(tid)
    if not t: return jsonify({'error': '로그인 필요'}), 401
    d = request.json
    if 'nickname' in d: t.nickname = d['nickname'][:30]
    if 'avatar' in d:   t.avatar = d['avatar']   # base64 data URL
    t.ready = True
    db.session.commit(); broadcast()
    return jsonify({'success': True, 'team': team_dict(t)})

@app.route('/api/team/logout', methods=['POST'])
def team_logout():
    tid = session.get('team_id')
    if tid:
        t = Team.query.get(tid)
        if t: t.ready = False; db.session.commit(); broadcast()
    session.clear()
    return jsonify({'success': True})

# ══════════════════════════════════════════════
# 선수 API
# ══════════════════════════════════════════════

@app.route('/api/players', methods=['GET'])
def get_players():
    return jsonify(all_players())

@app.route('/api/players', methods=['POST'])
def add_player():
    d = request.json
    if not d.get('name'): return jsonify({'error': '이름 필수'}), 400
    p = Player(name=d['name'], battletag=d.get('battletag',''),
               role=d.get('role','flex'), tier=d.get('tier','tier1'))
    db.session.add(p); db.session.commit(); broadcast()
    return jsonify({'success': True, 'id': p.id})

@app.route('/api/players/<int:pid>', methods=['PUT'])
def update_player(pid):
    p = Player.query.get_or_404(pid)
    d = request.json
    for f in ['name','battletag','role','tier']:
        if f in d: setattr(p, f, d[f])
    db.session.commit(); broadcast()
    return jsonify({'success': True})

@app.route('/api/players/<int:pid>', methods=['DELETE'])
def del_player(pid):
    p = Player.query.get_or_404(pid)
    db.session.delete(p); db.session.commit(); broadcast()
    return jsonify({'success': True})

# ══════════════════════════════════════════════
# 경매 API
# ══════════════════════════════════════════════

@app.route('/api/auction/start', methods=['POST'])
def start_auction():
    d = request.json
    if auction['active']: return jsonify({'error': '이미 진행 중'}), 400
    p = Player.query.get(d.get('player_id'))
    if not p: return jsonify({'error': '선수 없음'}), 404
    if p.is_auctioned: return jsonify({'error': '이미 경매됨'}), 400

    starting = int(d.get('starting_bid', 50))
    auction.update({
        'active': True,
        'player': player_dict(p),
        'current_bid': starting,
        'current_team': None,
        'timer': AUCTION_TIMER_SECONDS,
        'history': [],
        'timer_token': auction.get('timer_token', 0) + 1
    })
    log = AuctionLog(player_id=p.id, status='active', started_at=datetime.utcnow())
    db.session.add(log); db.session.commit()
    auction['log_id'] = log.id
    socketio.emit('auction_started', auction)
    socketio.start_background_task(run_auction_timer, auction['timer_token'])
    return jsonify({'success': True})

@app.route('/api/auction/bid', methods=['POST'])
def place_bid():
    if not auction['active']: return jsonify({'error': '진행 중인 경매 없음'}), 400
    d = request.json
    tid = d.get('team_id') or session.get('team_id')
    t = Team.query.get(tid)
    if not t: return jsonify({'error': '팀 없음'}), 404
    if auction['current_team'] and auction['current_team']['id'] == t.id:
        return jsonify({'error': '이미 최고 입찰 중인 팀입니다. 다른 팀의 입찰을 기다려주세요'}), 400

    amount = int(d['amount'])
    if amount <= auction['current_bid']:
        return jsonify({'error': f"현재 입찰가({auction['current_bid']}P)보다 높아야 합니다"}), 400
    rem = t.budget - t.spent
    if amount > rem:
        return jsonify({'error': f'예산 부족 (잔여 {rem}P)'}), 400

    auction['current_bid'] = amount
    auction['current_team'] = {'id': t.id, 'name': t.name,
                                'nickname': t.nickname or t.name,
                                'color': t.color}
    auction['timer'] = AUCTION_TIMER_SECONDS
    auction['history'].insert(0, {
        'team': t.nickname or t.name, 'color': t.color,
        'amount': amount, 'time': datetime.now().strftime('%H:%M:%S')
    })
    auction['timer_token'] = auction.get('timer_token', 0) + 1
    socketio.emit('bid_placed', auction)
    socketio.start_background_task(run_auction_timer, auction['timer_token'])
    return jsonify({'success': True})

def _finish_auction(sold):
    """경매를 종료 처리하는 내부 함수 (수동/자동 공통)"""
    if not auction['active']:
        return
    p = Player.query.get(auction['player']['id'])
    log = AuctionLog.query.get(auction.get('log_id'))

    if sold and auction['current_team']:
        t = Team.query.get(auction['current_team']['id'])
        t.spent += auction['current_bid']
        p.team_id = t.id
        p.points  = auction['current_bid']
        used = {pl.slot for pl in t.players if pl.slot}
        for sl in range(1, 5):
            if sl not in used:
                p.slot = sl; break
        if log:
            log.winning_team_id = t.id
            log.final_bid = auction['current_bid']
            log.status = 'sold'
    else:
        if log: log.status = 'passed'

    p.is_auctioned = True
    if log: log.ended_at = datetime.utcnow()
    db.session.commit()

    result = {**auction, 'ended': True, 'sold': sold}
    auction.update({'active': False, 'player': None, 'current_team': None,
                    'current_bid': 0, 'history': [], 'log_id': None})

    socketio.emit('auction_ended', result)
    try:
        socketio.emit('state_update', {
            'teams': all_teams(),
            'players': all_players(),
            'auction': auction
        })
    except Exception as e:
        print(f"[broadcast 오류] {e}")

def run_auction_timer(my_token):
    """서버 사이드 카운트다운. 0초가 되면 자동으로 낙찰/유찰 처리."""
    with app.app_context():
        while auction['active'] and auction.get('timer_token') == my_token:
            socketio.sleep(1)
            if not auction['active'] or auction.get('timer_token') != my_token:
                return
            auction['timer'] = max(0, auction['timer'] - 1)
            socketio.emit('timer_tick', {'timer': auction['timer']})
            if auction['timer'] <= 0:
                sold = auction['current_team'] is not None
                _finish_auction(sold)
                return

@app.route('/api/auction/end', methods=['POST'])
def end_auction():
    if not auction['active']: return jsonify({'error': '진행 중인 경매 없음'}), 400
    d = request.json
    sold = d.get('sold', True)
    auction['timer_token'] = auction.get('timer_token', 0) + 1  # 자동 타이머 중지
    _finish_auction(sold)
    return jsonify({'success': True})

@app.route('/api/auction/reset', methods=['POST'])
def reset_all():
    Player.query.update({'team_id': None, 'slot': None,
                         'is_auctioned': False, 'points': 0})
    Team.query.update({'spent': 0})
    AuctionLog.query.delete()
    db.session.commit()
    auction.update({'active': False, 'player': None, 'current_team': None,
                    'current_bid': 0, 'history': [], 'log_id': None,
                    'timer_token': auction.get('timer_token', 0) + 1})
    socketio.emit('auction_reset', {})
    broadcast()
    return jsonify({'success': True})

@app.route('/api/stats', methods=['GET'])
def stats():
    total = Player.query.count()
    done  = Player.query.filter_by(is_auctioned=True).count()
    return jsonify({'total': total, 'done': done, 'remaining': total - done,
                    'teams': Team.query.count()})

# ══════════════════════════════════════════════
# 디스코드 봇 웹훅 API
# /api/discord/register  POST  { secret, name, role, tier, battletag }
# ══════════════════════════════════════════════

DISCORD_SECRET = "discord-webhook-secret"   # 봇과 공유하는 시크릿

@app.route('/api/discord/register', methods=['POST'])
def discord_register():
    d = request.json
    if d.get('secret') != DISCORD_SECRET:
        return jsonify({'error': '인증 실패'}), 403
    p = Player(name=d['name'], battletag=d.get('battletag',''),
               role=d.get('role','flex'), tier=d.get('tier','tier1'))
    db.session.add(p); db.session.commit(); broadcast()
    return jsonify({'success': True, 'id': p.id, 'name': p.name})

# ══════════════════════════════════════════════
# 소켓
# ══════════════════════════════════════════════

@socketio.on('connect')
def on_connect():
    emit('state_update', {
        'teams': all_teams(),
        'players': all_players(),
        'auction': auction
    })

# ══════════════════════════════════════════════
# 실행
# ══════════════════════════════════════════════

with app.app_context():
    db.create_all()

if __name__ == '__main__':
    port = int(os.environ.get('PORT', 5000))
    print("\n" + "═"*46)
    print("  ⚡ OW 포인트 경매 시스템")
    print("═"*46)
    print(f"  메인화면:  http://localhost:{port}")
    print(f"  관리자:    http://localhost:{port}/admin")
    print(f"  관리자PW:  {', '.join(ADMIN_PASSWORDS.keys())}")
    print("═"*46 + "\n")
    socketio.run(app, host='0.0.0.0', port=port, debug=False, allow_unsafe_werkzeug=True)