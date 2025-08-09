import React, { useState, useEffect, useCallback } from 'react';
import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInAnonymously } from 'firebase/auth';
import { getFirestore, collection, doc, onSnapshot, setDoc, deleteDoc, query, writeBatch, getDocs } from 'firebase/firestore';
import { DndProvider, useDrag, useDrop } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';

// --- Helper Functions & Constants ---
const ItemTypes = { CARD: 'card' };
// Use a default app ID for local development
const appId = process.env.REACT_APP_PROJECT_ID || 'default-crm-app';

// --- Firebase Configuration ---
// This now reads directly from your .env.local file
const firebaseConfig = {
    apiKey: process.env.REACT_APP_API_KEY,
    authDomain: process.env.REACT_APP_AUTH_DOMAIN,
    projectId: process.env.REACT_APP_PROJECT_ID,
    storageBucket: process.env.REACT_APP_STORAGE_BUCKET,
    messagingSenderId: process.env.REACT_APP_MESSAGING_SENDER_ID,
    appId: process.env.REACT_APP_APP_ID
};

// --- Main App Component ---
function App() {
    const [auth, setAuth] = useState(null);
    const [db, setDb] = useState(null);
    const [userId, setUserId] = useState(null);
    const [isAuthReady, setIsAuthReady] = useState(false);
    const [activeTab, setActiveTab] = useState('kanban');

    // --- State Management ---
    const [columns, setColumns] = useState([]);
    const [leads, setLeads] = useState([]);
    const [contacts, setContacts] = useState([]);
    const [transactions, setTransactions] = useState([]);
    const [loading, setLoading] = useState(true);

    // --- Initialize Firebase ---
    useEffect(() => {
        // Add a check to ensure config is loaded
        if (!firebaseConfig.apiKey) {
            console.error("Firebase config is missing. Make sure .env.local is set up correctly.");
            setLoading(false);
            return;
        }
        const app = initializeApp(firebaseConfig);
        const firestore = getFirestore(app);
        const authInstance = getAuth(app);
        setDb(firestore);
        setAuth(authInstance);

        const unsubscribe = onAuthStateChanged(authInstance, async (user) => {
            if (user) {
                setUserId(user.uid);
            } else {
                try {
                    // For local dev, we just sign in anonymously
                    await signInAnonymously(authInstance);
                } catch (error) {
                    console.error("Anonymous Authentication Error:", error);
                }
            }
            setIsAuthReady(true);
        });

        return () => unsubscribe();
    }, []);

    // --- Firestore Data Subscriptions ---
    useEffect(() => {
        if (!isAuthReady || !db) return;

        setLoading(true);
        const dataCollectionPath = `artifacts/${appId}/public/data`;
        let initialColumnsCheck = false; 

        const unsubscribes = [
            onSnapshot(query(collection(db, `${dataCollectionPath}/columns`)), snapshot => {
                if (snapshot.empty && !initialColumnsCheck) {
                    const newColumnRef = doc(collection(db, `${dataCollectionPath}/columns`));
                    setDoc(newColumnRef, { title: 'Lead', order: 0 });
                }
                initialColumnsCheck = true; 

                const fetchedColumns = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
                fetchedColumns.sort((a, b) => a.order - b.order);
                setColumns(fetchedColumns);
            }),
            onSnapshot(query(collection(db, `${dataCollectionPath}/leads`)), snapshot => {
                setLeads(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
            }),
            onSnapshot(query(collection(db, `${dataCollectionPath}/contacts`)), snapshot => {
                setContacts(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
            }),
            onSnapshot(query(collection(db, `${dataCollectionPath}/transactions`)), snapshot => {
                setTransactions(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
            })
        ];
        
        setTimeout(() => setLoading(false), 500);

        return () => unsubscribes.forEach(unsub => unsub());
    }, [isAuthReady, db]);

    // --- Data Manipulation Functions ---
    const getCollectionRef = (collectionName) => collection(db, `artifacts/${appId}/public/data/${collectionName}`);

    const addColumn = async (title) => {
        if (!title.trim() || !db) return;
        const newOrder = columns.length > 0 ? Math.max(...columns.map(c => c.order)) + 1 : 0;
        const newColumnRef = doc(getCollectionRef('columns'));
        await setDoc(newColumnRef, { title, order: newOrder });
    };

    const addLead = async (leadData) => {
        if (!db) return;
        const newLeadRef = doc(getCollectionRef('leads'));
        await setDoc(newLeadRef, leadData);
    };

    const addContact = async (contactData) => {
        if (!contactData.name.trim() || !db) return;
        const newContactRef = doc(getCollectionRef('contacts'));
        await setDoc(newContactRef, contactData);
    };

    const addTransaction = async (transactionData) => {
        if (!transactionData.contactId || !transactionData.amount || !db) return;
        const newTransactionRef = doc(getCollectionRef('transactions'));
        await setDoc(newTransactionRef, { ...transactionData, createdAt: new Date().toISOString() });
    };

    const moveLead = useCallback(async (leadId, newColumnId) => {
        if (!db) return;
        const leadRef = doc(db, `artifacts/${appId}/public/data/leads`, leadId);
        await setDoc(leadRef, { columnId: newColumnId }, { merge: true });
    }, [db]);

    const reorderColumns = async (draggedId, targetId) => {
        const draggedColumn = columns.find(c => c.id === draggedId);
        const targetColumn = columns.find(c => c.id === targetId);
        if (!draggedColumn || !targetColumn || !db) return;

        const batch = writeBatch(db);
        const draggedRef = doc(db, `artifacts/${appId}/public/data/columns`, draggedId);
        const targetRef = doc(db, `artifacts/${appId}/public/data/columns`, targetId);

        batch.update(draggedRef, { order: targetColumn.order });
        batch.update(targetRef, { order: draggedColumn.order });

        await batch.commit();
    };
    
    const deleteColumn = async (columnId) => {
        if (!db) return;
        const userConfirmed = window.confirm("Are you sure you want to delete this column and all its leads? This action cannot be undone.");
        if (!userConfirmed) {
            return;
        }
        try {
            const batch = writeBatch(db);
            
            const columnRef = doc(db, `artifacts/${appId}/public/data/columns`, columnId);
            batch.delete(columnRef);

            const leadsInColumn = leads.filter(lead => lead.columnId === columnId);
            leadsInColumn.forEach(lead => {
                const leadRef = doc(db, `artifacts/${appId}/public/data/leads`, lead.id);
                batch.delete(leadRef);
            });

            await batch.commit();
        } catch (error) {
            console.error("Error deleting column: ", error);
        }
    };


    if (loading) {
        return <div className="loading-screen"><div className="loading-text">Loading CRM...</div></div>;
    }
    
    if (!firebaseConfig.apiKey) {
        return <div className="error-screen"><div className="error-text"><b>Firebase Configuration Error.</b><br/>Please make sure you have created a <code>.env.local</code> file in the root of your project and filled in your <code>REACT_APP_...</code> variables.</div></div>;
    }

    return (
        <DndProvider backend={HTML5Backend}>
            <div className="crm-container">
                <header className="app-header">
                    <div className="header-content">
                        <h1 className="app-title">Collaborative CRM</h1>
                        <nav className="app-nav">
                            {['kanban', 'contacts', 'financing'].map(tab => (
                                <button
                                    key={tab}
                                    onClick={() => setActiveTab(tab)}
                                    className={`nav-button ${activeTab === tab ? 'active' : ''}`}
                                >
                                    {tab.charAt(0).toUpperCase() + tab.slice(1)}
                                </button>
                            ))}
                        </nav>
                        <div className="user-id">User ID: {userId}</div>
                    </div>
                </header>
                <main className="main-content">
                    {activeTab === 'kanban' && <KanbanView columns={columns} leads={leads} moveLead={moveLead} addColumn={addColumn} addLead={addLead} reorderColumns={reorderColumns} deleteColumn={deleteColumn} />}
                    {activeTab === 'contacts' && <ContactsView contacts={contacts} addContact={addContact} />}
                    {activeTab === 'financing' && <FinancingView transactions={transactions} addTransaction={addTransaction} contacts={contacts} />}
                </main>
            </div>
        </DndProvider>
    );
}

// --- Kanban Components ---
const KanbanView = ({ columns, leads, moveLead, addColumn, addLead, reorderColumns, deleteColumn }) => {
    const [newColumnTitle, setNewColumnTitle] = useState('');
    const [newLeadName, setNewLeadName] = useState('');
    const [showAddLeadForm, setShowAddLeadForm] = useState(false);

    const handleAddColumn = (e) => {
        e.preventDefault();
        addColumn(newColumnTitle);
        setNewColumnTitle('');
    };

    const handleAddLead = () => {
        if (!newLeadName.trim() || columns.length === 0) return;
        const firstColumnId = columns[0].id;
        addLead({ name: newLeadName, columnId: firstColumnId });
        setNewLeadName('');
        setShowAddLeadForm(false);
    };

    return (
        <div>
            <div className="form-container">
                <form onSubmit={handleAddColumn} className="add-stage-form">
                    <input
                        type="text"
                        value={newColumnTitle}
                        onChange={(e) => setNewColumnTitle(e.target.value)}
                        placeholder="New Stage Title (e.g., 'Negotiation')"
                        className="form-input"
                    />
                    <button type="submit" className="button primary">Add Stage</button>
                </form>
            </div>
            <div className="kanban-board">
                {columns.map((col, index) => (
                    <Column
                        key={col.id}
                        column={col}
                        leads={leads.filter(lead => lead.columnId === col.id)}
                        moveLead={moveLead}
                        reorderColumns={reorderColumns}
                        deleteColumn={deleteColumn}
                    >
                         {index === 0 && (
                             <div className="add-lead-container">
                                {showAddLeadForm ? (
                                    <div className="add-lead-form">
                                        <input
                                            type="text"
                                            value={newLeadName}
                                            onChange={(e) => setNewLeadName(e.target.value)}
                                            placeholder="New Lead Name"
                                            className="form-input"
                                            autoFocus
                                        />
                                        <div className="add-lead-actions">
                                            <button onClick={() => setShowAddLeadForm(false)} className="button-link">Cancel</button>
                                            <button onClick={handleAddLead} className="button success small">Add</button>
                                        </div>
                                    </div>
                                ) : (
                                    <button onClick={() => setShowAddLeadForm(true)} className="button-add-lead">+ Add new lead</button>
                                )}
                            </div>
                         )}
                    </Column>
                ))}
            </div>
        </div>
    );
};

const Column = ({ column, leads, moveLead, children, reorderColumns, deleteColumn }) => {
    const [{ isOver }, drop] = useDrop(() => ({
        accept: ItemTypes.CARD,
        drop: (item) => moveLead(item.id, column.id),
        collect: monitor => ({ isOver: !!monitor.isOver() }),
    }));

    const [{ isDragging }, drag] = useDrag(() => ({
        type: 'COLUMN',
        item: { id: column.id },
        collect: monitor => ({ isDragging: !!monitor.isDragging() }),
    }));

    const [, dropReorder] = useDrop(() => ({
        accept: 'COLUMN',
        hover: (item) => {
            if (item.id !== column.id) {
                reorderColumns(item.id, column.id);
            }
        },
    }));

    return (
        <div ref={node => drag(dropReorder(node))} className={`kanban-column ${isDragging ? 'dragging' : ''}`}>
            <div className="column-header">
                <h3>{column.title}</h3>
                 <button onClick={() => deleteColumn(column.id)} className="delete-button">
                    &#x2715;
                </button>
            </div>
            <div ref={drop} className={`column-body ${isOver ? 'is-over' : ''}`}>
                {leads.map(lead => <Card key={lead.id} lead={lead} />)}
                {children}
            </div>
        </div>
    );
};


const Card = ({ lead }) => {
    const [{ isDragging }, drag] = useDrag(() => ({
        type: ItemTypes.CARD,
        item: { id: lead.id },
        collect: monitor => ({ isDragging: !!monitor.isDragging() }),
    }));

    return (
        <div
            ref={drag}
            className={`kanban-card ${isDragging ? 'dragging' : ''}`}
        >
            <p>{lead.name}</p>
        </div>
    );
};

// --- Contacts Components ---
const ContactsView = ({ contacts, addContact }) => {
    const [name, setName] = useState('');
    const [company, setCompany] = useState('');
    const [searchTerm, setSearchTerm] = useState('');

    const handleSubmit = (e) => {
        e.preventDefault();
        if (!name.trim()) return;
        addContact({ name, company });
        setName('');
        setCompany('');
    };
    
    const filteredContacts = contacts.filter(c => 
        (c.name && c.name.toLowerCase().includes(searchTerm.toLowerCase())) || 
        (c.company && c.company.toLowerCase().includes(searchTerm.toLowerCase()))
    );

    return (
        <div className="grid-container">
            <div className="grid-item">
                <div className="form-container">
                    <h2 className="form-title">Add New Contact</h2>
                    <form onSubmit={handleSubmit} className="form-vertical">
                        <input
                            type="text"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="Contact Name"
                            className="form-input"
                            required
                        />
                        <input
                            type="text"
                            value={company}
                            onChange={(e) => setCompany(e.target.value)}
                            placeholder="Company Name"
                            className="form-input"
                        />
                        <button type="submit" className="button primary full-width">Add Contact</button>
                    </form>
                </div>
            </div>
            <div className="grid-item-double">
                 <div className="list-container">
                    <h2 className="form-title">Contact List</h2>
                    <input 
                        type="text"
                        placeholder="Search contacts..."
                        value={searchTerm}
                        onChange={e => setSearchTerm(e.target.value)}
                        className="form-input search-input"
                    />
                    <div className="list">
                        {filteredContacts.length > 0 ? filteredContacts.map(contact => (
                            <div key={contact.id} className="list-item">
                                <div>
                                    <p className="list-item-title">{contact.name}</p>
                                    <p className="list-item-subtitle">{contact.company}</p>
                                </div>
                            </div>
                        )) : <p className="empty-list-text">No contacts found.</p>}
                    </div>
                 </div>
            </div>
        </div>
    );
};

// --- Financing Components ---
const FinancingView = ({ transactions, addTransaction, contacts }) => {
    const [contactId, setContactId] = useState('');
    const [amount, setAmount] = useState('');
    const [searchTerm, setSearchTerm] = useState('');

    const handleSubmit = (e) => {
        e.preventDefault();
        if (!contactId || !amount) return;
        addTransaction({ contactId, amount: parseFloat(amount), type: 'income' });
        setContactId('');
        setAmount('');
    };

    const totalIncome = transactions
        .filter(t => t.type === 'income')
        .reduce((sum, t) => sum + t.amount, 0);

    const getContactName = (id) => contacts.find(c => c.id === id)?.name || 'Unknown Contact';

    const filteredTransactions = transactions.filter(t => {
        const contactName = getContactName(t.contactId).toLowerCase();
        const search = searchTerm.toLowerCase();
        return contactName.includes(search) || t.amount.toString().includes(search);
    });

    return (
        <div className="grid-container">
            <div className="grid-item">
                <div className="form-container">
                    <h2 className="form-title">Add Income Entry</h2>
                    <form onSubmit={handleSubmit} className="form-vertical">
                        <select
                            value={contactId}
                            onChange={(e) => setContactId(e.target.value)}
                            className="form-input"
                            required
                        >
                            <option value="">Select Contact</option>
                            {contacts.map(contact => (
                                <option key={contact.id} value={contact.id}>{contact.name}</option>
                            ))}
                        </select>
                        <input
                            type="number"
                            value={amount}
                            onChange={(e) => setAmount(e.target.value)}
                            placeholder="Amount (PKR)"
                            className="form-input"
                            required
                        />
                        <button type="submit" className="button primary full-width">Add Income</button>
                    </form>
                </div>
                 <div className="summary-card">
                    <h3 className="summary-title">Total Income</h3>
                    <p className="summary-amount">PKR {totalIncome.toLocaleString()}</p>
                </div>
            </div>
            <div className="grid-item-double">
                <div className="list-container">
                    <h2 className="form-title">Income History</h2>
                     <input 
                        type="text"
                        placeholder="Search transactions..."
                        value={searchTerm}
                        onChange={e => setSearchTerm(e.target.value)}
                        className="form-input search-input"
                    />
                    <div className="list">
                        {filteredTransactions.length > 0 ? filteredTransactions.map(t => (
                            <div key={t.id} className="list-item">
                                <div>
                                    <p className="list-item-title">{getContactName(t.contactId)}</p>
                                    <p className="list-item-subtitle">{t.createdAt ? new Date(t.createdAt).toLocaleString() : 'No date'}</p>
                                </div>
                                <p className="list-item-amount">PKR {t.amount.toLocaleString()}</p>
                            </div>
                        )) : <p className="empty-list-text">No transactions found.</p>}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default App;
