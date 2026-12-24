// UI translation: swaps known English strings in the DOM, including ones rendered later. No entry = stays English.
const KEYS = 'Home|Movies|TV Shows|Anime|Sports|Live TV|Favorites|History|Settings|Search|Play|Back|Language|Playback & sources|Episode links|Privacy & ads|Content|Watch history|Data|Subtitle language|No preference|Low-resource mode|Clear watch history|Clear favorites|Reset to defaults|Erase all data|Manage sources|Saved.'.split('|');

const T: Record<string, string> = {
  vi: 'Trang chủ|Phim lẻ|Phim bộ|Anime|Thể thao|TV trực tiếp|Yêu thích|Lịch sử|Cài đặt|Tìm kiếm|Phát|Quay lại|Ngôn ngữ|Phát lại & nguồn|Liên kết tập|Riêng tư & quảng cáo|Nội dung|Lịch sử xem|Dữ liệu|Ngôn ngữ phụ đề|Không ưu tiên|Chế độ tiết kiệm|Xóa lịch sử xem|Xóa yêu thích|Khôi phục mặc định|Xóa mọi dữ liệu|Quản lý nguồn|Đã lưu.',
  es: 'Inicio|Películas|Series|Anime|Deportes|TV en vivo|Favoritos|Historial|Ajustes|Buscar|Reproducir|Atrás|Idioma|Reproducción y fuentes|Enlaces de episodios|Privacidad y anuncios|Contenido|Historial de visualización|Datos|Idioma de subtítulos|Sin preferencia|Modo de bajos recursos|Borrar historial|Borrar favoritos|Restablecer valores|Borrar todos los datos|Gestionar fuentes|Guardado.',
  fr: 'Accueil|Films|Séries|Anime|Sports|TV en direct|Favoris|Historique|Paramètres|Rechercher|Lire|Retour|Langue|Lecture et sources|Liens des épisodes|Confidentialité et pubs|Contenu|Historique de visionnage|Données|Langue des sous-titres|Aucune préférence|Mode économe|Effacer l’historique|Effacer les favoris|Réinitialiser|Effacer toutes les données|Gérer les sources|Enregistré.',
  de: 'Start|Filme|Serien|Anime|Sport|Live-TV|Favoriten|Verlauf|Einstellungen|Suchen|Abspielen|Zurück|Sprache|Wiedergabe & Quellen|Episodenlinks|Datenschutz & Werbung|Inhalte|Wiedergabeverlauf|Daten|Untertitelsprache|Keine Präferenz|Sparmodus|Verlauf löschen|Favoriten löschen|Zurücksetzen|Alle Daten löschen|Quellen verwalten|Gespeichert.',
  pt: 'Início|Filmes|Séries|Anime|Esportes|TV ao vivo|Favoritos|Histórico|Configurações|Pesquisar|Reproduzir|Voltar|Idioma|Reprodução e fontes|Links de episódios|Privacidade e anúncios|Conteúdo|Histórico de exibição|Dados|Idioma das legendas|Sem preferência|Modo econômico|Limpar histórico|Limpar favoritos|Restaurar padrões|Apagar todos os dados|Gerenciar fontes|Salvo.',
  it: 'Home|Film|Serie TV|Anime|Sport|TV in diretta|Preferiti|Cronologia|Impostazioni|Cerca|Riproduci|Indietro|Lingua|Riproduzione e fonti|Link degli episodi|Privacy e annunci|Contenuti|Cronologia visioni|Dati|Lingua dei sottotitoli|Nessuna preferenza|Modalità leggera|Cancella cronologia|Cancella preferiti|Ripristina predefiniti|Cancella tutti i dati|Gestisci fonti|Salvato.',
  ru: 'Главная|Фильмы|Сериалы|Аниме|Спорт|Прямой эфир|Избранное|История|Настройки|Поиск|Смотреть|Назад|Язык|Воспроизведение и источники|Ссылки на серии|Приватность и реклама|Контент|История просмотра|Данные|Язык субтитров|Без предпочтений|Экономный режим|Очистить историю|Очистить избранное|Сбросить настройки|Стереть все данные|Управление источниками|Сохранено.',
  ja: 'ホーム|映画|テレビ番組|アニメ|スポーツ|ライブTV|お気に入り|履歴|設定|検索|再生|戻る|言語|再生とソース|エピソードリンク|プライバシーと広告|コンテンツ|視聴履歴|データ|字幕の言語|指定なし|省リソースモード|視聴履歴を消去|お気に入りを消去|初期設定に戻す|全データを消去|ソースを管理|保存しました。',
  ko: '홈|영화|TV 프로그램|애니메이션|스포츠|실시간 TV|즐겨찾기|기록|설정|검색|재생|뒤로|언어|재생 및 소스|에피소드 링크|개인정보 및 광고|콘텐츠|시청 기록|데이터|자막 언어|선호 없음|저사양 모드|시청 기록 삭제|즐겨찾기 삭제|기본값 복원|모든 데이터 삭제|소스 관리|저장됨.',
  zh: '首页|电影|电视剧|动漫|体育|电视直播|收藏|历史|设置|搜索|播放|返回|语言|播放与来源|剧集链接|隐私与广告|内容|观看历史|数据|字幕语言|无偏好|低资源模式|清除观看历史|清除收藏|恢复默认|清除所有数据|管理来源|已保存。',
  ar: 'الرئيسية|أفلام|مسلسلات|أنمي|رياضة|بث مباشر|المفضلة|السجل|الإعدادات|بحث|تشغيل|رجوع|اللغة|التشغيل والمصادر|روابط الحلقات|الخصوصية والإعلانات|المحتوى|سجل المشاهدة|البيانات|لغة الترجمة|بلا تفضيل|وضع توفير الموارد|مسح سجل المشاهدة|مسح المفضلة|استعادة الافتراضي|مسح كل البيانات|إدارة المصادر|تم الحفظ.',
  id: 'Beranda|Film|Acara TV|Anime|Olahraga|TV Langsung|Favorit|Riwayat|Pengaturan|Cari|Putar|Kembali|Bahasa|Pemutaran & sumber|Tautan episode|Privasi & iklan|Konten|Riwayat tontonan|Data|Bahasa subtitel|Tanpa preferensi|Mode hemat daya|Hapus riwayat tontonan|Hapus favorit|Atur ulang|Hapus semua data|Kelola sumber|Tersimpan.',
  th: 'หน้าแรก|ภาพยนตร์|รายการทีวี|อนิเมะ|กีฬา|ทีวีสด|รายการโปรด|ประวัติ|การตั้งค่า|ค้นหา|เล่น|กลับ|ภาษา|การเล่นและแหล่งที่มา|ลิงก์ตอน|ความเป็นส่วนตัวและโฆษณา|เนื้อหา|ประวัติการรับชม|ข้อมูล|ภาษาคำบรรยาย|ไม่ระบุ|โหมดประหยัดทรัพยากร|ล้างประวัติการรับชม|ล้างรายการโปรด|คืนค่าเริ่มต้น|ลบข้อมูลทั้งหมด|จัดการแหล่งที่มา|บันทึกแล้ว',
  hi: 'होम|फ़िल्में|टीवी शो|ऐनिमे|खेल|लाइव टीवी|पसंदीदा|इतिहास|सेटिंग्स|खोजें|चलाएँ|वापस|भाषा|प्लेबैक और स्रोत|एपिसोड लिंक|गोपनीयता और विज्ञापन|सामग्री|देखने का इतिहास|डेटा|उपशीर्षक भाषा|कोई प्राथमिकता नहीं|कम-संसाधन मोड|देखने का इतिहास मिटाएँ|पसंदीदा मिटाएँ|डिफ़ॉल्ट पर रीसेट करें|सारा डेटा मिटाएँ|स्रोत प्रबंधित करें|सहेजा गया।',
  tr: 'Ana Sayfa|Filmler|Diziler|Anime|Spor|Canlı TV|Favoriler|Geçmiş|Ayarlar|Ara|Oynat|Geri|Dil|Oynatma ve kaynaklar|Bölüm bağlantıları|Gizlilik ve reklamlar|İçerik|İzleme geçmişi|Veriler|Altyazı dili|Tercih yok|Düşük kaynak modu|İzleme geçmişini temizle|Favorileri temizle|Varsayılanlara sıfırla|Tüm verileri sil|Kaynakları yönet|Kaydedildi.'
};

// index.html strings
const PAGE_KEYS = 'Discover;Updates;✕ Clear;Search titles...;Check for Updates;Clear the search bar;Details;Back to Browse;Episodes;Return to episode list;Ad & Tracker Shield;Active;This Stream;All-Time Blocked;Popups;Ads;Trackers;Blocked on this stream;Nothing blocked yet. Ads, trackers and popups are stopped automatically.;Toggle Fullscreen (F);Toggle Fullscreen;Connecting to stream;Connecting to peers...;Finding peers…;Keep waiting;Try again;Choose another source;Mute (M);Volume;Previous Episode;Next Episode;⏮ Previous;Next ⏭;Audio Track;Subtitle Track;Audio: Default;Subtitles: Off'.split(';');

const PAGE: Record<string, string> = {
  vi: 'Khám phá;Cập nhật;✕ Xóa;Tìm phim...;Kiểm tra cập nhật;Xóa ô tìm kiếm;Chi tiết;Về trang duyệt;Các tập;Về danh sách tập;Chặn quảng cáo & theo dõi;Đang bật;Luồng này;Tổng đã chặn;Cửa sổ bật lên;Quảng cáo;Trình theo dõi;Đã chặn trên luồng này;Chưa chặn gì. Quảng cáo, trình theo dõi và cửa sổ bật lên được chặn tự động.;Toàn màn hình (F);Toàn màn hình;Đang kết nối luồng;Đang kết nối peer...;Đang tìm peer…;Tiếp tục chờ;Thử lại;Chọn nguồn khác;Tắt tiếng (M);Âm lượng;Tập trước;Tập sau;⏮ Trước;Sau ⏭;Kênh âm thanh;Phụ đề;Âm thanh: Mặc định;Phụ đề: Tắt',
  es: 'Descubrir;Actualizaciones;✕ Borrar;Buscar títulos...;Buscar actualizaciones;Borrar la búsqueda;Detalles;Volver a explorar;Episodios;Volver a los episodios;Bloqueador de anuncios y rastreadores;Activo;Esta emisión;Total bloqueado;Ventanas emergentes;Anuncios;Rastreadores;Bloqueado en esta emisión;Nada bloqueado aún. Los anuncios, rastreadores y ventanas emergentes se bloquean automáticamente.;Pantalla completa (F);Pantalla completa;Conectando a la emisión;Conectando con pares...;Buscando pares…;Seguir esperando;Reintentar;Elegir otra fuente;Silenciar (M);Volumen;Episodio anterior;Episodio siguiente;⏮ Anterior;Siguiente ⏭;Pista de audio;Pista de subtítulos;Audio: Predeterminado;Subtítulos: No',
  fr: 'Découvrir;Mises à jour;✕ Effacer;Rechercher des titres...;Vérifier les mises à jour;Effacer la recherche;Détails;Retour au catalogue;Épisodes;Retour aux épisodes;Bloqueur de pubs et traqueurs;Actif;Ce flux;Total bloqué;Pop-ups;Pubs;Traqueurs;Bloqué sur ce flux;Rien de bloqué. Pubs, traqueurs et pop-ups sont arrêtés automatiquement.;Plein écran (F);Plein écran;Connexion au flux;Connexion aux pairs...;Recherche de pairs…;Patienter;Réessayer;Choisir une autre source;Muet (M);Volume;Épisode précédent;Épisode suivant;⏮ Précédent;Suivant ⏭;Piste audio;Piste de sous-titres;Audio : par défaut;Sous-titres : non',
  de: 'Entdecken;Updates;✕ Leeren;Titel suchen...;Nach Updates suchen;Suchfeld leeren;Details;Zurück zur Übersicht;Episoden;Zur Episodenliste;Werbe- & Trackerschutz;Aktiv;Dieser Stream;Insgesamt blockiert;Pop-ups;Werbung;Tracker;In diesem Stream blockiert;Noch nichts blockiert. Werbung, Tracker und Pop-ups werden automatisch gestoppt.;Vollbild (F);Vollbild;Verbindung zum Stream;Verbinde mit Peers...;Suche Peers…;Weiter warten;Erneut versuchen;Andere Quelle wählen;Stumm (M);Lautstärke;Vorherige Episode;Nächste Episode;⏮ Zurück;Weiter ⏭;Tonspur;Untertitelspur;Audio: Standard;Untertitel: Aus',
  pt: 'Descobrir;Atualizações;✕ Limpar;Pesquisar títulos...;Verificar atualizações;Limpar a pesquisa;Detalhes;Voltar ao catálogo;Episódios;Voltar aos episódios;Bloqueio de anúncios e rastreadores;Ativo;Esta transmissão;Total bloqueado;Pop-ups;Anúncios;Rastreadores;Bloqueados nesta transmissão;Nada bloqueado ainda. Anúncios, rastreadores e pop-ups são barrados automaticamente.;Tela cheia (F);Tela cheia;Conectando à transmissão;Conectando aos pares...;Procurando pares…;Continuar esperando;Tentar de novo;Escolher outra fonte;Silenciar (M);Volume;Episódio anterior;Próximo episódio;⏮ Anterior;Próximo ⏭;Faixa de áudio;Faixa de legendas;Áudio: Padrão;Legendas: Desligadas',
  it: 'Scopri;Aggiornamenti;✕ Cancella;Cerca titoli...;Controlla aggiornamenti;Svuota la ricerca;Dettagli;Torna al catalogo;Episodi;Torna agli episodi;Blocco annunci e tracker;Attivo;Questo flusso;Totale bloccati;Popup;Annunci;Tracker;Bloccati in questo flusso;Ancora nulla di bloccato. Annunci, tracker e popup vengono fermati automaticamente.;Schermo intero (F);Schermo intero;Connessione al flusso;Connessione ai peer...;Ricerca peer…;Continua ad attendere;Riprova;Scegli un’altra fonte;Muto (M);Volume;Episodio precedente;Episodio successivo;⏮ Precedente;Successivo ⏭;Traccia audio;Traccia sottotitoli;Audio: predefinito;Sottotitoli: no',
  ru: 'Обзор;Обновления;✕ Очистить;Поиск...;Проверить обновления;Очистить поиск;Подробности;Назад в каталог;Серии;К списку серий;Блокировка рекламы и трекеров;Активно;Этот поток;Всего заблокировано;Всплывающие окна;Реклама;Трекеры;Заблокировано в этом потоке;Пока ничего не заблокировано. Реклама, трекеры и всплывающие окна блокируются автоматически.;Полный экран (F);Полный экран;Подключение к потоку;Подключение к пирам...;Поиск пиров…;Подождать ещё;Повторить;Выбрать другой источник;Без звука (M);Громкость;Предыдущая серия;Следующая серия;⏮ Назад;Далее ⏭;Аудиодорожка;Дорожка субтитров;Аудио: по умолчанию;Субтитры: выкл.',
  ja: '見つける;アップデート;✕ クリア;作品を検索...;アップデートを確認;検索欄を消去;詳細;一覧に戻る;エピソード;エピソード一覧に戻る;広告・トラッカーブロック;有効;この配信;累計ブロック数;ポップアップ;広告;トラッカー;この配信でブロックした項目;まだブロックはありません。広告、トラッカー、ポップアップは自動で遮断されます。;全画面表示 (F);全画面表示;配信に接続中;ピアに接続中...;ピアを検索中…;待つ;再試行;別のソースを選ぶ;ミュート (M);音量;前のエピソード;次のエピソード;⏮ 前へ;次へ ⏭;音声トラック;字幕トラック;音声: 既定;字幕: オフ',
  ko: '둘러보기;업데이트;✕ 지우기;제목 검색...;업데이트 확인;검색어 지우기;상세 정보;목록으로;에피소드;에피소드 목록으로;광고·추적기 차단;작동 중;현재 스트림;누적 차단;팝업;광고;추적기;이 스트림에서 차단됨;아직 차단된 항목이 없습니다. 광고, 추적기, 팝업은 자동으로 차단됩니다.;전체 화면 (F);전체 화면;스트림 연결 중;피어 연결 중...;피어 찾는 중…;계속 기다리기;다시 시도;다른 소스 선택;음소거 (M);음량;이전 에피소드;다음 에피소드;⏮ 이전;다음 ⏭;오디오 트랙;자막 트랙;오디오: 기본;자막: 끔',
  zh: '发现;更新;✕ 清除;搜索影片...;检查更新;清空搜索栏;详情;返回浏览;剧集;返回剧集列表;广告与跟踪拦截;已启用;本次播放;累计拦截;弹窗;广告;跟踪器;本次播放已拦截;尚未拦截任何内容。广告、跟踪器和弹窗会自动拦截。;全屏 (F);全屏;正在连接视频流;正在连接节点...;正在查找节点…;继续等待;重试;选择其他来源;静音 (M);音量;上一集;下一集;⏮ 上一集;下一集 ⏭;音轨;字幕轨道;音频：默认;字幕：关闭',
  ar: 'استكشف;التحديثات;✕ مسح;ابحث عن عنوان...;التحقق من التحديثات;مسح خانة البحث;التفاصيل;العودة للتصفح;الحلقات;العودة لقائمة الحلقات;حاجب الإعلانات والمتعقبات;مفعّل;هذا البث;إجمالي المحجوب;النوافذ المنبثقة;الإعلانات;المتعقبات;المحجوب في هذا البث;لم يُحجب شيء بعد. تُوقف الإعلانات والمتعقبات والنوافذ المنبثقة تلقائيًا.;ملء الشاشة (F);ملء الشاشة;جارٍ الاتصال بالبث;جارٍ الاتصال بالأقران...;جارٍ البحث عن أقران…;مواصلة الانتظار;إعادة المحاولة;اختر مصدرًا آخر;كتم الصوت (M);مستوى الصوت;الحلقة السابقة;الحلقة التالية;⏮ السابق;التالي ⏭;المسار الصوتي;مسار الترجمة;الصوت: الافتراضي;الترجمة: متوقفة',
  id: 'Jelajahi;Pembaruan;✕ Bersihkan;Cari judul...;Periksa pembaruan;Kosongkan pencarian;Detail;Kembali menjelajah;Episode;Kembali ke daftar episode;Pemblokir iklan & pelacak;Aktif;Siaran ini;Total diblokir;Popup;Iklan;Pelacak;Diblokir di siaran ini;Belum ada yang diblokir. Iklan, pelacak, dan popup dihentikan otomatis.;Layar penuh (F);Layar penuh;Menghubungkan ke siaran;Menghubungkan ke peer...;Mencari peer…;Tetap tunggu;Coba lagi;Pilih sumber lain;Bisukan (M);Volume;Episode sebelumnya;Episode berikutnya;⏮ Sebelumnya;Berikutnya ⏭;Trek audio;Trek subtitel;Audio: Bawaan;Subtitel: Mati',
  th: 'สำรวจ;อัปเดต;✕ ล้าง;ค้นหาชื่อเรื่อง...;ตรวจหาอัปเดต;ล้างช่องค้นหา;รายละเอียด;กลับไปเลือกดู;ตอน;กลับไปรายการตอน;ตัวบล็อกโฆษณาและตัวติดตาม;ทำงานอยู่;สตรีมนี้;บล็อกทั้งหมด;ป๊อปอัป;โฆษณา;ตัวติดตาม;ที่บล็อกในสตรีมนี้;ยังไม่มีการบล็อก โฆษณา ตัวติดตาม และป๊อปอัปจะถูกหยุดโดยอัตโนมัติ;เต็มจอ (F);เต็มจอ;กำลังเชื่อมต่อสตรีม;กำลังเชื่อมต่อเพียร์...;กำลังค้นหาเพียร์…;รอต่อ;ลองอีกครั้ง;เลือกแหล่งอื่น;ปิดเสียง (M);ระดับเสียง;ตอนก่อนหน้า;ตอนถัดไป;⏮ ก่อนหน้า;ถัดไป ⏭;แทร็กเสียง;แทร็กคำบรรยาย;เสียง: ค่าเริ่มต้น;คำบรรยาย: ปิด',
  hi: 'खोजबीन;अपडेट;✕ साफ़ करें;शीर्षक खोजें...;अपडेट जाँचें;खोज पट्टी साफ़ करें;विवरण;ब्राउज़ पर लौटें;एपिसोड;एपिसोड सूची पर लौटें;विज्ञापन और ट्रैकर अवरोधक;सक्रिय;यह स्ट्रीम;कुल अवरुद्ध;पॉपअप;विज्ञापन;ट्रैकर;इस स्ट्रीम पर अवरुद्ध;अभी कुछ अवरुद्ध नहीं। विज्ञापन, ट्रैकर और पॉपअप अपने-आप रोके जाते हैं।;फ़ुलस्क्रीन (F);फ़ुलस्क्रीन;स्ट्रीम से जुड़ रहा है;पीयर से जुड़ रहा है...;पीयर खोज रहा है…;प्रतीक्षा जारी रखें;फिर कोशिश करें;दूसरा स्रोत चुनें;म्यूट (M);आवाज़;पिछला एपिसोड;अगला एपिसोड;⏮ पिछला;अगला ⏭;ऑडियो ट्रैक;उपशीर्षक ट्रैक;ऑडियो: डिफ़ॉल्ट;उपशीर्षक: बंद',
  tr: 'Keşfet;Güncellemeler;✕ Temizle;Başlık ara...;Güncellemeleri denetle;Aramayı temizle;Ayrıntılar;Göz atmaya dön;Bölümler;Bölüm listesine dön;Reklam ve izleyici engelleyici;Etkin;Bu yayın;Toplam engellenen;Açılır pencereler;Reklamlar;İzleyiciler;Bu yayında engellenenler;Henüz engellenen yok. Reklamlar, izleyiciler ve açılır pencereler otomatik durdurulur.;Tam ekran (F);Tam ekran;Yayına bağlanılıyor;Eşlere bağlanılıyor...;Eşler aranıyor…;Beklemeye devam et;Tekrar dene;Başka kaynak seç;Sesi kapat (M);Ses düzeyi;Önceki bölüm;Sonraki bölüm;⏮ Önceki;Sonraki ⏭;Ses parçası;Altyazı parçası;Ses: Varsayılan;Altyazı: Kapalı'
};

// Language card
const CARD: Record<string, [string, string]> = {
  vi: ['Chọn ngôn ngữ hiển thị của Pearl.', 'Xem trước'],
  es: ['Elige el idioma en que se muestra Pearl.', 'Vista previa'],
  fr: ['Choisissez la langue d’affichage de Pearl.', 'Aperçu'],
  de: ['Wähle die Anzeigesprache von Pearl.', 'Vorschau'],
  pt: ['Escolha o idioma de exibição do Pearl.', 'Prévia'],
  it: ['Scegli la lingua di Pearl.', 'Anteprima'],
  ru: ['Выберите язык интерфейса Pearl.', 'Предпросмотр'],
  ja: ['Pearl の表示言語を選択します。', 'プレビュー'],
  ko: ['Pearl에 표시할 언어를 선택하세요.', '미리보기'],
  zh: ['选择 Pearl 的显示语言。', '预览'],
  ar: ['اختر لغة عرض Pearl.', 'معاينة'],
  id: ['Pilih bahasa tampilan Pearl.', 'Pratinjau'],
  th: ['เลือกภาษาที่ใช้แสดงใน Pearl', 'ตัวอย่าง'],
  hi: ['Pearl की प्रदर्शन भाषा चुनें।', 'पूर्वावलोकन'],
  tr: ['Pearl’ün görüntüleneceği dili seçin.', 'Önizleme']
};

// Home page
const HOME: Record<string, string> = {
  vi: 'Xem tiếp;Đề xuất cho bạn;Tuyển chọn mới;▶ Xem ngay',
  es: 'Seguir viendo;Recomendado para ti;Novedades;▶ Ver ahora',
  fr: 'Reprendre;Recommandé pour vous;Nouveautés;▶ Regarder',
  de: 'Weiterschauen;Für dich empfohlen;Neu für dich;▶ Jetzt ansehen',
  pt: 'Continuar assistindo;Recomendados para você;Novidades;▶ Assistir agora',
  it: 'Continua a guardare;Consigliati per te;Nuove scelte;▶ Guarda ora',
  ru: 'Продолжить просмотр;Рекомендуем вам;Новинки;▶ Смотреть',
  ja: '続きを見る;あなたへのおすすめ;新着ピックアップ;▶ 今すぐ見る',
  ko: '이어 보기;추천 작품;새로운 추천;▶ 지금 보기',
  zh: '继续观看;为你推荐;新片精选;▶ 立即观看',
  ar: 'متابعة المشاهدة;موصى به لك;اختيارات جديدة;▶ شاهد الآن',
  id: 'Lanjutkan menonton;Rekomendasi untuk Anda;Pilihan baru;▶ Tonton sekarang',
  th: 'ดูต่อ;แนะนำสำหรับคุณ;รายการใหม่;▶ ดูเลย',
  hi: 'देखना जारी रखें;आपके लिए सुझाव;नई पसंद;▶ अभी देखें',
  tr: 'İzlemeye devam et;Sana önerilenler;Yeni seçimler;▶ Şimdi izle'
};

// Buttons from main.ts
const BUTTONS: Record<string, string> = {
  vi: '▶ Phát;Thêm vào yêu thích;Bỏ yêu thích;Xóa;Lưu nguồn;Đã hiểu;Nhắc tôi sau;Về trang chủ;Phát lại từ 0:00;Đến trang;Bấm lần nữa để xác nhận;Phim',
  es: '▶ Reproducir;Añadir a favoritos;Quitar de favoritos;Quitar;Guardar fuente;Entendido;Recordar más tarde;Salir al inicio;Reiniciar desde 0:00;Ir a la página;Pulsa otra vez para confirmar;Película',
  fr: '▶ Lire;Ajouter aux favoris;Retirer des favoris;Retirer;Enregistrer la source;Compris;Me le rappeler;Retour à l’accueil;Reprendre à 0:00;Aller à la page;Cliquez à nouveau pour confirmer;Film',
  de: '▶ Abspielen;Zu Favoriten hinzufügen;Aus Favoriten entfernen;Entfernen;Quelle speichern;Verstanden;Später erinnern;Zur Startseite;Ab 0:00 neu starten;Zur Seite;Zum Bestätigen erneut klicken;Film',
  pt: '▶ Reproduzir;Adicionar aos favoritos;Remover dos favoritos;Remover;Salvar fonte;Entendi;Lembrar depois;Sair para o início;Reiniciar do 0:00;Ir para a página;Clique de novo para confirmar;Filme',
  it: '▶ Riproduci;Aggiungi ai preferiti;Rimuovi dai preferiti;Rimuovi;Salva fonte;Ho capito;Ricordamelo dopo;Torna alla home;Ricomincia da 0:00;Vai alla pagina;Clicca di nuovo per confermare;Film',
  ru: '▶ Смотреть;Добавить в избранное;Убрать из избранного;Удалить;Сохранить источник;Понятно;Напомнить позже;На главную;Начать с 0:00;Перейти на страницу;Нажмите ещё раз для подтверждения;Фильм',
  ja: '▶ 再生;お気に入りに追加;お気に入りから削除;削除;ソースを保存;了解;後で通知;ホームに戻る;最初から再生;ページへ移動;もう一度クリックして確定;映画',
  ko: '▶ 재생;즐겨찾기에 추가;즐겨찾기에서 제거;제거;소스 저장;확인;나중에 알림;홈으로 나가기;처음부터 다시;페이지로 이동;한 번 더 눌러 확인;영화',
  zh: '▶ 播放;添加到收藏;取消收藏;移除;保存来源;知道了;稍后提醒;返回首页;从 0:00 重新播放;前往页面;再次点击确认;电影',
  ar: '▶ تشغيل;أضف إلى المفضلة;أزل من المفضلة;إزالة;حفظ المصدر;فهمت;ذكّرني لاحقًا;الخروج للرئيسية;البدء من 0:00;انتقل إلى الصفحة;انقر مجددًا للتأكيد;فيلم',
  id: '▶ Putar;Tambah ke favorit;Hapus dari favorit;Hapus;Simpan sumber;Mengerti;Ingatkan nanti;Keluar ke beranda;Ulang dari 0:00;Buka halaman;Klik lagi untuk konfirmasi;Film',
  th: '▶ เล่น;เพิ่มในรายการโปรด;นำออกจากรายการโปรด;นำออก;บันทึกแหล่ง;เข้าใจแล้ว;เตือนภายหลัง;กลับหน้าแรก;เริ่มใหม่จาก 0:00;ไปที่หน้า;คลิกอีกครั้งเพื่อยืนยัน;ภาพยนตร์',
  hi: '▶ चलाएँ;पसंदीदा में जोड़ें;पसंदीदा से हटाएँ;हटाएँ;स्रोत सहेजें;समझ गया;बाद में याद दिलाएँ;होम पर जाएँ;0:00 से दोबारा;पेज पर जाएँ;पुष्टि के लिए फिर क्लिक करें;फ़िल्म',
  tr: '▶ Oynat;Favorilere ekle;Favorilerden çıkar;Kaldır;Kaynağı kaydet;Anladım;Sonra hatırlat;Ana sayfaya çık;0:00’dan başlat;Sayfaya git;Onaylamak için tekrar tıkla;Film'
};

const ATTRS = ['placeholder', 'title', 'aria-label'];
const seen = new WeakMap<Node, Map<string, { en: string; out: string }>>();
let dict = new Map<string, string>();

// Titles and descriptions: English -> UI language, saved so cached catalogs stay translated.
let content = new Map<string, string>();
let current = 'en';
let refresh: number | undefined;
const TMDB_CODES: Record<string, string> = { pt: 'pt-BR', zh: 'zh-CN' };
const unsaved = new Set<string>(); // 18+ text is kept in memory only
const storeKey = () => `pearl_i18n_content_${current}`;

export async function learnContent(url: string, english: any, fetcher: (u: string) => Promise<any>, adult = false): Promise<void> {
  const lang = current;
  if (lang === 'en') return;
  try {
    const local = await fetcher(`${url}${url.includes('?') ? '&' : '?'}language=${TMDB_CODES[lang] ?? lang}`);
    if (lang !== current) return;
    pair(english, local, adult);
  } catch {
    // No translation: the English text stays.
  }
  publish();
}

export async function learnAnime(
  media: any[],
  base: string,
  key: string,
  fetcher: (u: string) => Promise<any>,
  pick: (results: any[], title: string) => any
): Promise<void> {
  const lang = current;
  if (lang === 'en') return;
  const queue = media.filter((a) => {
    const title = a.title?.english || a.title?.romaji;
    // Sequels would match the base show and take its title and synopsis, so they stay as they are.
    return title && !content.has(title.trim()) && !/season\s*\d|\d(st|nd|rd|th) season|part\s*\d/i.test(title);
  });
  const one = async (a: any) => {
    const title: string = a.title.english || a.title.romaji;
    try {
      const search = await fetcher(`${base}/search/multi?api_key=${key}&include_adult=${!!a.isAdult}&query=${encodeURIComponent(title)}`);
      const hit = pick(search.results, title);
      // Only an exact title match: a wrong show is worse than untranslated text.
      const norm = (t?: string) => (t ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      if (!hit || lang !== current || ![hit.name, hit.title, hit.original_name, hit.original_title].some((n) => norm(n) === norm(title))) return;
      const local = await fetcher(`${base}/${hit.media_type ?? 'tv'}/${hit.id}?api_key=${key}&language=${TMDB_CODES[lang] ?? lang}`);
      if (lang !== current) return;
      const overview = (a.description || '').replace(/<[^>]*>?/gm, '');
      pair({ title, overview }, { title: local.name || local.title, overview: local.overview }, !!a.isAdult);
    } catch {
      // No match: this one stays as it is.
    }
  };
  for (let i = 0; i < queue.length; i += 4) {
    await Promise.all(queue.slice(i, i + 4).map(one));
    publish();
  }
}

function publish(): void {
  try {
    localStorage.setItem(storeKey(), JSON.stringify([...content].filter(([k]) => !unsaved.has(k)).slice(-1500)));
  } catch {
    // Storage full: translations last for this session.
  }
  window.clearTimeout(refresh);
  refresh = window.setTimeout(() => walk(document.body), 100);
}

// Matches the two responses up by id and records each title / description that differs.
function pair(a: any, b: any, adult: boolean): void {
  if (!a || !b) return;
  for (const key of ['title', 'name', 'overview']) {
    if (typeof a[key] === 'string' && b[key] && a[key] !== b[key]) {
      content.set(a[key].trim(), b[key]);
      if (adult) unsaved.add(a[key].trim());
    }
  }
  for (const list of ['results', 'episodes', 'seasons']) {
    a[list]?.forEach((item: any) => pair(item, b[list]?.find((other: any) => other.id === item.id), adult));
  }
}

// Translated text -> English, so text the app copied from the screen never stays in the old language.
const originals = new Map<string, string>();

function swap(node: Node, slot: string, value: string, write: (v: string) => void): void {
  const slots = seen.get(node) ?? new Map<string, { en: string; out: string }>();
  const prev = slots.get(slot);
  // Unchanged since we wrote it: keep its source. Otherwise the app wrote it, possibly copying translated text.
  const en = prev && prev.out === value ? prev.en : (originals.get(value.trim()) ?? value);
  // Card text is data: only fetched titles apply there, never the UI word list.
  const hit = content.get(en.trim()) ?? (isDataNode(node) ? undefined : dict.get(en.trim()));
  const out = hit ? en.replace(en.trim(), () => hit) : en;
  if (hit) originals.set(hit.trim(), en.trim());
  slots.set(slot, { en, out });
  seen.set(node, slots);
  if (out !== value) write(out);
}

function isDataNode(node: Node): boolean {
  const el = node instanceof Element ? node : node.parentElement;
  return !!el?.closest('.media-card') && !el.closest('button');
}

function walk(node: Node): void {
  const el = node instanceof Element ? node : node.parentElement;
  // Titles on cards and language names are data, not UI text.
  if (!el || el.closest('script, style, [data-no-translate]')) return;
  if (node instanceof Text) return swap(node, 'text', node.data, (v) => (node.data = v));
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v) swap(el, a, v, (next) => el.setAttribute(a, next));
  }
  node.childNodes.forEach(walk);
}

export function setUiLanguage(lang: string): void {
  dict = new Map((T[lang]?.split('|') ?? []).map((v, i) => [KEYS[i], v]));
  PAGE[lang]?.split(';').forEach((v, i) => dict.set(PAGE_KEYS[i], v));
  HOME[lang]?.split(';').forEach((v, i) => dict.set(['Continue Watching', 'Recommended For You', 'New Picks', '▶ Watch Now'][i], v));
  BUTTONS[lang]?.split(';').forEach((v, i) => dict.set(['▶ Play', 'Add to Favorites', 'Remove from Favorites', 'Remove', 'Save Source', 'Got It', 'Remind me later', 'Exit to Home', 'Restart from 0:00', 'Go to page', 'Click again to confirm', 'Movie'][i], v));
  CARD[lang]?.forEach((v, i) => dict.set(['Choose the language Pearl is shown in.', 'Preview'][i], v));
  current = T[lang] ? lang : 'en';
  try {
    content = new Map(JSON.parse(localStorage.getItem(storeKey()) ?? '[]'));
  } catch {
    content = new Map();
  }
  document.documentElement.lang = T[lang] ? lang : 'en';
  walk(document.body);
}

export function initTranslations(lang: string): void {
  setUiLanguage(lang);
  new MutationObserver((records) => {
    for (const r of records) r.type === 'childList' ? r.addedNodes.forEach(walk) : walk(r.target);
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}