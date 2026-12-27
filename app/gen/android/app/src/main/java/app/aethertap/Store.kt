package app.aethertap

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteException
import android.database.sqlite.SQLiteOpenHelper
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The address prefix of the card searches, whose kept answers are the ones that pile up. */
private const val SEARCH = "/api/cards/search?"

/** A change made while the server could not be reached, sent in order when it can. */
data class Waiting(
    val id: Long,
    val method: String,
    val path: String,
    val body: String?,
    val kind: String,
    /** What it changes, in words, for the line that says a change could not be kept. */
    val about: String,
    val detail: String,
    val at: Long,
)

/** What the app keeps on the device: the last answer the server gave, the changes that wait for it,
 * and small values this device keeps for itself. Http lives here, so tests use an in-memory fake. */
interface Store {
    /** The answer kept for [path], as the server sent it, or null. */
    suspend fun answer(path: String): String?

    suspend fun keep(path: String, text: String)

    /** Every change that waits, oldest first. */
    suspend fun waiting(): List<Waiting>

    /** Keeps [change] and every edit in one transaction; a null edit forgets that answer. Returns the
     * number given to the change. */
    suspend fun hold(change: Waiting, edits: Map<String, String?>): Long

    suspend fun sent(id: Long)

    /** Points the waiting changes under [from] at [to]. The [from] must end at a `/`: a move from
     * `/api/decks/-5` touches `/api/decks/-5/cards/1` but never `/api/decks/-55`. */
    suspend fun moveWaiting(from: String, to: String)

    /** Gives the waiting change [id] a new body. */
    suspend fun updateBody(id: Long, body: String)

    suspend fun value(name: String): String?

    /** A null [text] forgets the value. */
    suspend fun setValue(name: String, text: String?)

    /** Forgets the value at [name] while it still holds [text]; a value changed in between stays. */
    suspend fun clearValue(name: String, text: String)

    /** Forgets everything kept: answers, waiting changes and values. */
    suspend fun clear()
}

/** The [Store] on the device. A plain SQLite file of its own, away from the old app's Room file. */
class SqlStore(context: Context) : SQLiteOpenHelper(context, "app.db", null, 1), Store {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE answers (path TEXT PRIMARY KEY NOT NULL, json TEXT NOT NULL)")
        db.execSQL(
            "CREATE TABLE waiting (id INTEGER PRIMARY KEY AUTOINCREMENT, method TEXT NOT NULL, " +
                "path TEXT NOT NULL, body TEXT, kind TEXT NOT NULL, about TEXT NOT NULL, " +
                "detail TEXT NOT NULL, at INTEGER NOT NULL)",
        )
        db.execSQL("CREATE TABLE kept (name TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    override suspend fun answer(path: String): String? = withContext(Dispatchers.IO) {
        try {
            readableDatabase.query("answers", arrayOf("json"), "path = ?", arrayOf(path), null, null, null).use {
                if (it.moveToFirst()) it.getString(0) else null
            }
        } catch (_: SQLiteException) {
            // Android reads at most 2 MB of a row at once; a row too big for that reads as no
            // answer, and the server is asked again.
            null
        }
    }

    override suspend fun keep(path: String, text: String) = withContext(Dispatchers.IO) {
        val db = writableDatabase
        // A text over 1.5 MB could never be read back; the path is forgotten instead of kept, so
        // an older, smaller answer is not shown as if it were current, and the server answers it.
        if (text.length > 1_500_000) {
            db.delete("answers", "path = ?", arrayOf(path))
            return@withContext
        }
        db.execSQL(
            "INSERT OR REPLACE INTO answers (path, json) VALUES (?, ?)",
            arrayOf(path, text),
        )
        // Search answers pile up, each page of results its own row; only the newest 200 stay. A
        // replaced row gets a new rowid, so the newest are the highest.
        if (path.startsWith(SEARCH)) {
            db.execSQL(
                "DELETE FROM answers WHERE path LIKE ? AND rowid NOT IN " +
                    "(SELECT rowid FROM answers WHERE path LIKE ? ORDER BY rowid DESC LIMIT 200)",
                arrayOf("$SEARCH%", "$SEARCH%"),
            )
        }
    }

    override suspend fun waiting(): List<Waiting> = withContext(Dispatchers.IO) {
        readableDatabase.rawQuery(
            "SELECT id, method, path, body, kind, about, detail, at FROM waiting ORDER BY id",
            null,
        ).use { cursor ->
            val list = ArrayList<Waiting>()
            while (cursor.moveToNext()) {
                list.add(
                    Waiting(
                        id = cursor.getLong(0),
                        method = cursor.getString(1),
                        path = cursor.getString(2),
                        body = cursor.getString(3),
                        kind = cursor.getString(4),
                        about = cursor.getString(5),
                        detail = cursor.getString(6),
                        at = cursor.getLong(7),
                    ),
                )
            }
            list
        }
    }

    override suspend fun hold(change: Waiting, edits: Map<String, String?>): Long = withContext(Dispatchers.IO) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val id = db.insert(
                "waiting",
                null,
                ContentValues().apply {
                    put("method", change.method)
                    put("path", change.path)
                    if (change.body != null) put("body", change.body)
                    put("kind", change.kind)
                    put("about", change.about)
                    put("detail", change.detail)
                    put("at", change.at)
                },
            )
            for ((path, text) in edits) {
                if (text == null) {
                    db.delete("answers", "path = ?", arrayOf(path))
                } else {
                    db.insertWithOnConflict(
                        "answers",
                        null,
                        ContentValues().apply {
                            put("path", path)
                            put("json", text)
                        },
                        SQLiteDatabase.CONFLICT_REPLACE,
                    )
                }
            }
            db.setTransactionSuccessful()
            id
        } finally {
            db.endTransaction()
        }
    }

    override suspend fun sent(id: Long) {
        withContext(Dispatchers.IO) { writableDatabase.delete("waiting", "id = ?", arrayOf(id.toString())) }
    }

    override suspend fun moveWaiting(from: String, to: String) = withContext(Dispatchers.IO) {
        writableDatabase.execSQL(
            "UPDATE waiting SET path = ? || substr(path, ?) WHERE path = ? OR path LIKE ?",
            arrayOf<Any>(to, from.length + 1, from, "$from/%"),
        )
    }

    override suspend fun updateBody(id: Long, body: String) = withContext(Dispatchers.IO) {
        writableDatabase.execSQL("UPDATE waiting SET body = ? WHERE id = ?", arrayOf<Any>(body, id))
    }

    override suspend fun value(name: String): String? = withContext(Dispatchers.IO) {
        readableDatabase.query("kept", arrayOf("value"), "name = ?", arrayOf(name), null, null, null).use {
            if (it.moveToFirst()) it.getString(0) else null
        }
    }

    override suspend fun setValue(name: String, text: String?) = withContext(Dispatchers.IO) {
        if (text == null) {
            writableDatabase.execSQL("DELETE FROM kept WHERE name = ?", arrayOf(name))
        } else {
            writableDatabase.execSQL("INSERT OR REPLACE INTO kept (name, value) VALUES (?, ?)", arrayOf(name, text))
        }
    }

    override suspend fun clearValue(name: String, text: String) = withContext(Dispatchers.IO) {
        writableDatabase.execSQL("DELETE FROM kept WHERE name = ? AND value = ?", arrayOf(name, text))
    }

    override suspend fun clear() = withContext(Dispatchers.IO) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("answers", null, null)
            db.delete("waiting", null, null)
            db.delete("kept", null, null)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }
}