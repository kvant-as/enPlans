import os
from website import create_app, socketio

app = create_app()

# Режим отладки только если в website/.env стоит DEBUG=true (локально).
# Без переменной — false: на сервере отладчик Flask открывать нельзя.
DEBUG = os.getenv('DEBUG', 'false').strip().lower() in ('1', 'true', 'yes', 'on')

if __name__ == '__main__':
    socketio.run(app,
                host="0.0.0.0",
                port=os.getenv('PORT'),
                debug=DEBUG,
                allow_unsafe_werkzeug=True)
